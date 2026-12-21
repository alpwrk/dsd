use crate::auth::{ApiErr, ApiResult};
use crate::collectors::containers;
use crate::models::*;
use crate::state::AppState;
use crate::util;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt};

pub const DEFAULT_UPDATE_INTERVAL_HOURS: u64 = 6;
pub const HOST_UPGRADE_OUTPUT_CAP: usize = 128 * 1024;

// ---------------- Host OS upgrade ----------------

#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct HostUpgradeStatus {
    pub running: bool,
    pub manager: Option<String>,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
    pub success: Option<bool>,
    pub exit_code: Option<i32>,
    pub output: String,
    pub error: Option<String>,
}

/// Pure mapping from package-manager name to its upgrade command.
pub fn host_upgrade_command(manager: &str) -> Option<(&'static str, Vec<&'static str>)> {
    match manager {
        "dnf" => Some(("dnf", vec!["upgrade", "-y"])),
        "apt" | "apt-get" => Some((
            "sh",
            vec!["-c", "DEBIAN_FRONTEND=noninteractive apt-get update && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y"],
        )),
        "pacman" => Some(("pacman", vec!["-Syu", "--noconfirm"])),
        "apk" => Some(("apk", vec!["upgrade", "--no-cache"])),
        "zypper" => Some(("zypper", vec!["-n", "update"])),
        _ => None,
    }
}

/// Whether host OS auto-updates are enabled (default off).
pub fn host_auto_update_enabled(state: &AppState) -> bool {
    state.db.setting_get("host_auto_update").map(|v| v == "1").unwrap_or(false)
}

pub fn set_host_auto_update(state: &AppState, enabled: bool) {
    state.db.setting_set("host_auto_update", if enabled { "1" } else { "0" });
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    let (a, b) = (a.as_bytes(), b.as_bytes());
    let mut diff = (a.len() ^ b.len()) as u8;
    let max = a.len().max(b.len());
    for i in 0..max {
        let x = if i < a.len() { a[i] } else { 0 };
        let y = if i < b.len() { b[i] } else { 0 };
        diff |= x ^ y;
    }
    diff == 0
}

/// Run a password-check command, feeding `stdin_data` to its stdin (never via
/// argv, never logged). Exit 0 = valid; non-zero = invalid (401).
async fn run_password_check(program: &str, args: &[&str], stdin_data: &str) -> ApiResult<()> {
    let mut cmd = tokio::process::Command::new(program);
    cmd.args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let mut child = cmd
        .spawn()
        .map_err(|e| ApiErr::internal(format!("sudo verification unavailable: {e}")))?;
    if let Some(mut stdin) = child.stdin.take() {
        let data = stdin_data.to_string();
        let _ = stdin.write_all(data.as_bytes()).await;
        let _ = stdin.flush().await;
        drop(stdin);
    }
    match tokio::time::timeout(std::time::Duration::from_secs(10), child.wait()).await {
        Ok(Ok(status)) if status.success() => Ok(()),
        Ok(Ok(_)) => Err(ApiErr("Invalid sudo password".into(), 401)),
        Ok(Err(e)) => Err(ApiErr::internal(format!("sudo verification failed: {e}"))),
        Err(_) => {
            let _ = child.kill().await;
            Err(ApiErr::internal("sudo verification timed out".into()))
        }
    }
}

async fn verify_sudo_password_prod(password: &str) -> ApiResult<()> {
    if util::is_root() {
        let chkpwd = ["/usr/sbin/unix_chkpwd", "/sbin/unix_chkpwd"]
            .iter()
            .find(|p| std::path::Path::new(**p).exists())
            .map(|p| (*p).to_string());
        if let Some(chk) = chkpwd {
            let data = format!("{password}\0");
            return run_password_check(&chk, &["root", "nullok"], &data).await;
        }
        // Fall back to sudo -v below.
    }
    let sudo = util::which("sudo").unwrap_or_else(|| "sudo".into());
    let data = format!("{password}\n");
    run_password_check(&sudo, &["-S", "-k", "-p", "", "-v"], &data).await
}

/// Verify a sudo password without needing a terminal.
///
/// Empty password -> 400. Under `#[cfg(test)]`, a set
/// `DSD_TEST_SUDO_PASSWORD` env var acts as a deterministic verifier so
/// tests never need real host sudo. The password is never logged, stored,
/// or passed in argv.
pub async fn verify_sudo_password(password: &str) -> ApiResult<()> {
    if password.is_empty() {
        return Err(ApiErr("sudo password is required".into(), 400));
    }
    #[cfg(test)]
    {
        if let Ok(expected) = std::env::var("DSD_TEST_SUDO_PASSWORD") {
            return if constant_time_eq(password, &expected) {
                Ok(())
            } else {
                Err(ApiErr("Invalid sudo password".into(), 401))
            };
        }
    }
    verify_sudo_password_prod(password).await
}

/// State-aware verifier: a per-state test hook (set only by tests) takes
/// precedence, then the free-function verifier. Production never sets the hook.
pub async fn verify_sudo_password_for_state(state: &AppState, password: &str) -> ApiResult<()> {
    if password.is_empty() {
        return Err(ApiErr("sudo password is required".into(), 400));
    }
    let hook = state
        .test_sudo_password
        .lock()
        .ok()
        .and_then(|g| g.clone());
    if let Some(expected) = hook {
        return if constant_time_eq(password, &expected) {
            Ok(())
        } else {
            Err(ApiErr("Invalid sudo password".into(), 401))
        };
    }
    verify_sudo_password(password).await
}

/// RAII guard clearing `host_updating` on drop, including panic/error paths.
struct HostUpdatingGuard {
    flag: Arc<AtomicBool>,
}
impl HostUpdatingGuard {
    fn acquire(state: &AppState) -> ApiResult<Self> {
        state
            .host_updating
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .map(|_| Self { flag: state.host_updating.clone() })
            .map_err(|_| ApiErr("host OS upgrade already in progress".into(), 409))
    }
}
impl Drop for HostUpdatingGuard {
    fn drop(&mut self) {
        self.flag.store(false, Ordering::SeqCst);
    }
}

fn append_capped(output: &mut String, line: &str) {
    output.push_str(line);
    output.push('\n');
    if output.len() > HOST_UPGRADE_OUTPUT_CAP {
        let split = output.len() - HOST_UPGRADE_OUTPUT_CAP;
        let mut boundary = split;
        while boundary < output.len() && !output.is_char_boundary(boundary) {
            boundary += 1;
        }
        output.drain(..boundary);
    }
}

fn is_test_stub_mode(state: &AppState) -> bool {
    let hooked = state.test_sudo_password.lock().map(|g| g.is_some()).unwrap_or(false);
    if hooked {
        return true;
    }
    #[cfg(test)]
    {
        if std::env::var("DSD_TEST_SUDO_PASSWORD").is_ok() {
            return true;
        }
    }
    false
}

/// Acquire the host-upgrade guard, mark the status running, and spawn the
/// background upgrade task. Returns the running status snapshot.
pub async fn launch_host_upgrade(
    state: &AppState,
    actor: &str,
    manager: String,
    password: Option<String>,
) -> ApiResult<HostUpgradeStatus> {
    let guard = HostUpdatingGuard::acquire(state)?;
    let (prog, args): (&'static str, Vec<&'static str>) = if is_test_stub_mode(state) {
        // Tests must never run a real OS upgrade on the test host.
        ("true", vec![])
    } else {
        host_upgrade_command(&manager)
            .ok_or_else(|| ApiErr::bad("no supported package manager detected"))?
    };
    let started = now_rfc3339();
    {
        let mut st = state.host_upgrade_status.write().await;
        *st = HostUpgradeStatus {
            running: true,
            manager: Some(manager.clone()),
            started_at: Some(started),
            finished_at: None,
            success: None,
            exit_code: None,
            output: String::new(),
            error: None,
        };
    }
    let status_snapshot = state.host_upgrade_status.read().await.clone();
    let task_state = state.clone();
    let task_actor = actor.to_string();
    let task_manager = manager.clone();
    tokio::spawn(async move {
        let _guard = guard;
        let status_arc = task_state.host_upgrade_status.clone();
        let mut exit_code: Option<i32> = None;
        let mut error: Option<String> = None;
        let mut success = false;

        let use_sudo = !util::is_root() && !(prog == "true" && args.is_empty());
        let mut cmd = if use_sudo {
            let mut c = tokio::process::Command::new("sudo");
            c.arg("-S").arg("-k").arg("-p").arg("");
            c.arg(prog).args(&args);
            c
        } else {
            let mut c = tokio::process::Command::new(prog);
            c.args(&args);
            c
        };
        cmd.stdin(if use_sudo { Stdio::piped() } else { Stdio::null() })
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        cmd.env("LC_ALL", "C");

        match cmd.spawn() {
            Ok(mut child) => {
                if use_sudo {
                    if let Some(mut stdin) = child.stdin.take() {
                        if let Some(pw) = &password {
                            let _ = stdin.write_all(format!("{pw}\n").as_bytes()).await;
                            let _ = stdin.flush().await;
                        }
                        drop(stdin);
                    }
                }
                // Drain merged stdout+stderr line by line into the status.
                let mut readers = Vec::new();
                if let Some(out) = child.stdout.take() {
                    let arc = status_arc.clone();
                    readers.push(tokio::spawn(async move {
                        let mut lines = tokio::io::BufReader::new(out).lines();
                        while let Ok(Some(line)) = lines.next_line().await {
                            let mut st = arc.write().await;
                            append_capped(&mut st.output, &line);
                        }
                    }));
                }
                if let Some(err) = child.stderr.take() {
                    let arc = status_arc.clone();
                    readers.push(tokio::spawn(async move {
                        let mut lines = tokio::io::BufReader::new(err).lines();
                        while let Ok(Some(line)) = lines.next_line().await {
                            let mut st = arc.write().await;
                            append_capped(&mut st.output, &line);
                        }
                    }));
                }
                match tokio::time::timeout(std::time::Duration::from_secs(30 * 60), child.wait()).await {
                    Ok(Ok(status)) => {
                        exit_code = status.code();
                        success = status.success();
                        if !success {
                            error = Some(format!("host upgrade exited with code {:?}", status.code()));
                        }
                    }
                    Ok(Err(e)) => {
                        error = Some(format!("host upgrade failed: {e}"));
                    }
                    Err(_) => {
                        let _ = child.kill().await;
                        let _ = child.wait().await;
                        error = Some("host upgrade timed out after 30 minutes".into());
                    }
                }
                for r in readers {
                    let _ = r.await;
                }
            }
            Err(e) => {
                error = Some(format!("failed to start host upgrade: {e}"));
            }
        }

        {
            let mut st = status_arc.write().await;
            st.running = false;
            st.finished_at = Some(now_rfc3339());
            st.exit_code = exit_code;
            st.success = Some(success);
            if error.is_some() {
                st.error = error.clone();
            }
        }
        let _ = check_host_packages(&task_state).await;
        task_state.db.audit(&task_actor, "host-os-upgrade", &task_manager);
        // `_guard` drops here (and on panic), releasing `host_updating`.
        drop(_guard);
    });
    Ok(status_snapshot)
}

/// Parse an OCI image reference into (registry, repository, tag, digest).
/// Docker Hub short names (`nginx`, `library/nginx`, `user/img`) map to
/// `docker.io` (with `library/` prefix when no namespace is given).
pub fn parse_image_ref(input: &str) -> (String, String, String, Option<String>) {
    let (without_digest, digest) = match input.split_once('@') {
        Some((a, d)) => (a.to_string(), Some(d.to_string())),
        None => (input.to_string(), None),
    };
    let (name_part, tag) = match without_digest.rfind(':') {
        Some(idx) if idx > without_digest.rfind('/').unwrap_or(0) => {
            (without_digest[..idx].to_string(), without_digest[idx + 1..].to_string())
        }
        _ => (without_digest.clone(), "latest".to_string()),
    };
    let parts: Vec<&str> = name_part.split('/').collect();
    let first = parts.first().copied().unwrap_or("");
    let looks_like_registry = first.contains('.') || first.contains(':') || first == "localhost";
    if looks_like_registry && parts.len() >= 2 {
        (first.to_string(), parts[1..].join("/"), tag, digest)
    } else if parts.len() == 1 {
        ("docker.io".into(), format!("library/{name_part}"), tag, digest)
    } else {
        ("docker.io".into(), name_part, tag, digest)
    }
}

/// Split an image reference into (fromImage repo string, tag) for `/images/create`.
pub fn split_pull_ref(input: &str) -> (String, String) {
    let without_digest = input.split('@').next().unwrap_or(input);
    match without_digest.rfind(':') {
        Some(idx) if idx > without_digest.rfind('/').unwrap_or(0) => {
            (without_digest[..idx].to_string(), without_digest[idx + 1..].to_string())
        }
        _ => (without_digest.to_string(), "latest".to_string()),
    }
}

fn registry_base(registry: &str) -> String {
    match registry {
        "docker.io" | "index.docker.io" => "https://registry-1.docker.io".into(),
        r => format!("https://{r}"),
    }
}

const ACCEPTS: &str = "application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json";

async fn fetch_token(state: &AppState, realm: &str, service: &str, scope: &str) -> Option<String> {
    let url = format!("{}?service={}&scope={}", realm, urlencoding(service), urlencoding(scope));
    let resp = state.http.get(&url).send().await.ok()?;
    let v: serde_json::Value = resp.json().await.ok()?;
    v.get("token").or_else(|| v.get("access_token")).and_then(|x| x.as_str()).map(|s| s.to_string())
}

fn urlencoding(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => out.push(b as char),
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

#[derive(Debug, Clone)]
pub struct RemoteManifestInfo {
    /// Top-level `docker-content-digest` (index or single-arch manifest).
    pub top_digest: String,
    /// All known acceptable digests (top-level + child platform manifests in an index).
    pub all_digests: Vec<String>,
}

async fn registry_auth_token(state: &AppState, registry: &str, repo: &str, challenge: &str) -> Option<String> {
    let (mut realm, mut service, mut scope) = (String::new(), String::new(), String::new());
    for part in challenge.split(',') {
        let part = part.trim();
        if let Some(v) = part.strip_prefix("realm=").or_else(|| part.strip_prefix("Bearer realm=")) {
            realm = v.trim_matches('"').to_string();
        } else if let Some(v) = part.strip_prefix("service=") {
            service = v.trim_matches('"').to_string();
        } else if let Some(v) = part.strip_prefix("scope=") {
            scope = v.trim_matches('"').to_string();
        }
    }
    if realm.is_empty() {
        realm = match registry {
            "ghcr.io" => "https://ghcr.io/token".into(),
            "lscr.io" => "https://lscr.io/token".into(),
            "quay.io" => "https://quay.io/v2/auth".into(),
            _ => "https://auth.docker.io/token".into(),
        };
        if service.is_empty() {
            service = if registry == "docker.io" { "registry.docker.io".into() } else { registry.to_string() };
        }
    }
    if scope.is_empty() {
        scope = format!("repository:{repo}:pull");
    }
    fetch_token(state, &realm, &service, &scope).await
}

/// Fetch the remote manifest digest(s) for an image. Handles Bearer token auth
/// and extracts child platform manifest digests when the remote tag is a
/// multi-arch index/manifest list (so Podman/Docker storing either the index
/// digest OR the arch-specific manifest digest never produces false positives).
pub async fn remote_manifest_info(state: &AppState, image: &str) -> Option<RemoteManifestInfo> {
    let (registry, repo, tag, digest) = parse_image_ref(image);
    let reference = digest.unwrap_or(tag);
    let base = registry_base(&registry);
    let url = format!("{base}/v2/{repo}/manifests/{reference}");

    // Use GET so we can inspect the manifest list/index for child digests.
    let mut resp = state.http.get(&url).header("Accept", ACCEPTS).send().await.ok()?;
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        let challenge = resp
            .headers()
            .get("www-authenticate")
            .and_then(|h| h.to_str().ok())
            .unwrap_or("")
            .to_string();
        let token = registry_auth_token(state, &registry, &repo, &challenge).await?;
        resp = state.http.get(&url).header("Accept", ACCEPTS).bearer_auth(&token).send().await.ok()?;
    }
    if !resp.status().is_success() {
        return None;
    }
    let top_digest = resp
        .headers()
        .get("docker-content-digest")
        .and_then(|h| h.to_str().ok())
        .map(|s| s.trim().to_string())?;
    let mut all_digests = vec![normalize_digest(&top_digest)];
    if let Ok(body) = resp.json::<serde_json::Value>().await {
        if let Some(arr) = body.get("manifests").and_then(|x| x.as_array()) {
            for m in arr {
                if let Some(d) = m.get("digest").and_then(|x| x.as_str()) {
                    let norm = normalize_digest(d);
                    if !norm.is_empty() && !all_digests.contains(&norm) {
                        all_digests.push(norm);
                    }
                }
            }
        }
    }
    Some(RemoteManifestInfo { top_digest, all_digests })
}

pub fn detect_package_manager() -> Option<String> {
    for (bin, name) in [
        ("dnf", "dnf"),
        ("apt-get", "apt-get"),
        ("apt", "apt"),
        ("pacman", "pacman"),
        ("apk", "apk"),
        ("zypper", "zypper"),
    ] {
        if util::which(bin).is_some() {
            return Some(name.into());
        }
    }
    None
}

/// Parse `LC_ALL=C dnf check-update -q` output into pending package count.
/// Stops at `Obsoleting Packages` so obsolete entries aren't double-counted.
pub fn parse_dnf_check_update(out: &str) -> u32 {
    let mut count = 0u32;
    for raw in out.lines() {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        let lower = line.to_ascii_lowercase();
        if lower.starts_with("obsoleting packages") || lower.starts_with("security:") {
            break;
        }
        if lower.starts_with("last metadata") || lower.starts_with("updating ") {
            continue;
        }
        let mut cols = line.split_whitespace();
        let pkg = cols.next().unwrap_or("");
        let ver = cols.next().unwrap_or("");
        let repo = cols.next().unwrap_or("");
        if pkg.contains('.') && !ver.is_empty() && !repo.is_empty() {
            count += 1;
        }
    }
    count
}

/// Read cached host package update info from SQLite (never fabricates a timestamp).
pub fn host_packages_cached(state: &AppState) -> HostPackages {
    let manager = state
        .db
        .setting_get("host_packages_manager")
        .filter(|s| !s.is_empty())
        .or_else(detect_package_manager);
    let pending_count = state
        .db
        .setting_get("host_packages_pending")
        .and_then(|s| s.parse::<u32>().ok())
        .unwrap_or(0);
    let checked_at = state
        .db
        .setting_get("host_packages_checked_at")
        .filter(|s| !s.is_empty());
    HostPackages { manager, pending_count, checked_at }
}

/// Actively probe the host package manager and persist results + real timestamp.
pub async fn check_host_packages(state: &AppState) -> HostPackages {
    let manager = detect_package_manager();
    let mut pending = 0u32;
    match manager.as_deref() {
        Some("dnf") => {
            let mut c = tokio::process::Command::new("dnf");
            c.env("LC_ALL", "C").args(["check-update", "-q"]);
            let (out, _err, _ok) = util::run_capture(&mut c, 60).await;
            pending = parse_dnf_check_update(&out);
        }
        Some("pacman") => {
            let mut c = tokio::process::Command::new("pacman");
            c.env("LC_ALL", "C").args(["-Qu"]);
            let (out, _err, _ok) = util::run_capture(&mut c, 20).await;
            pending = out.lines().filter(|l| !l.trim().is_empty()).count() as u32;
        }
        Some("apt") | Some("apt-get") => {
            let mut c = tokio::process::Command::new("apt");
            c.env("LC_ALL", "C").args(["list", "--upgradable"]);
            let (out, _err, _ok) = util::run_capture(&mut c, 30).await;
            pending = out.lines().skip(1).filter(|l| l.contains('/')).count() as u32;
        }
        Some("zypper") => {
            let mut c = tokio::process::Command::new("zypper");
            c.env("LC_ALL", "C").args(["list-updates"]);
            let (out, _err, _ok) = util::run_capture(&mut c, 30).await;
            pending = out
                .lines()
                .filter(|l| {
                    let l = l.trim();
                    !l.is_empty()
                        && !l.starts_with('-')
                        && !l.to_ascii_lowercase().starts_with("updates available")
                        && l.contains('|')
                })
                .count() as u32;
        }
        Some("apk") => {
            let mut c = tokio::process::Command::new("apk");
            c.env("LC_ALL", "C").args(["list", "--upgradable"]);
            let (out, _err, _ok) = util::run_capture(&mut c, 30).await;
            pending = out.lines().filter(|l| !l.trim().is_empty()).count() as u32;
        }
        _ => {}
    }
    let checked = now_rfc3339();
    state.db.setting_set("host_packages_manager", manager.as_deref().unwrap_or(""));
    state.db.setting_set("host_packages_pending", &pending.to_string());
    state.db.setting_set("host_packages_checked_at", &checked);
    HostPackages { manager, pending_count: pending, checked_at: Some(checked) }
}

pub async fn build_updates(state: &AppState, check_remote: bool) -> Vec<UpdateInfo> {
    let containers = containers::list_containers(state).await;
    let cached_all = state.db.list_updates();
    if !check_remote {
        return containers
            .iter()
            .map(|c| {
                let cached = cached_all
                    .iter()
                    .find(|u| u.runtime_id == c.runtime_id && u.container_id == c.id);
                UpdateInfo {
                    runtime_id: c.runtime_id.clone(),
                    container_id: c.id.clone(),
                    name: c.name.clone(),
                    image: c.image.clone(),
                    engine: c.engine.clone(),
                    local_digest: cached.and_then(|u| u.local_digest.clone()),
                    remote_digest: cached.and_then(|u| u.remote_digest.clone()),
                    update_available: cached.map(|u| u.update_available).unwrap_or(false),
                    checked_at: cached.and_then(|u| u.checked_at.clone()),
                }
            })
            .collect();
    }

    // Deduplicate remote registry manifest lookups by unique image reference and run concurrently.
    let mut unique_images: Vec<String> = containers.iter().map(|c| c.image.clone()).collect();
    unique_images.sort();
    unique_images.dedup();
    let sem = Arc::new(tokio::sync::Semaphore::new(6));
    let remote_futs = unique_images.into_iter().map(|img| {
        let st = state.clone();
        let sem = sem.clone();
        async move {
            let _permit = sem.acquire_owned().await.ok();
            let info = remote_manifest_info(&st, &img).await;
            (img, info)
        }
    });
    let remote_map: std::collections::HashMap<String, Option<RemoteManifestInfo>> =
        futures_util::future::join_all(remote_futs).await.into_iter().collect();

    let inspect_sem = Arc::new(tokio::sync::Semaphore::new(8));
    let container_futs = containers.into_iter().map(|c| {
        let st = state.clone();
        let remote_info = remote_map.get(&c.image).cloned().flatten();
        let sem = inspect_sem.clone();
        async move {
            let _permit = sem.acquire_owned().await.ok();
            let remote = remote_info.as_ref().map(|r| r.top_digest.clone());
            let local_digests = inspect_image_digests(&st, &c.runtime_id, &c.id, &c.image)
                .await
                .unwrap_or_default();
            let local = local_digests.first().cloned();
            let avail = match (&remote_info, local_digests.is_empty()) {
                (Some(r), false) => {
                    let matches_any = local_digests
                        .iter()
                        .map(|d| normalize_digest(d))
                        .any(|ld| r.all_digests.contains(&ld));
                    !matches_any
                }
                _ => false,
            };
            let ui = UpdateInfo {
                runtime_id: c.runtime_id,
                container_id: c.id,
                name: c.name,
                image: c.image,
                engine: c.engine,
                local_digest: local,
                remote_digest: remote,
                update_available: avail,
                checked_at: Some(now_rfc3339()),
            };
            st.db.put_update(&ui);
            ui
        }
    });
    let out = futures_util::future::join_all(container_futs).await;
    state.db.setting_set("updates_last_checked_at", &now_rfc3339());
    out
}

pub async fn run_full_check(state: &AppState) -> (Vec<UpdateInfo>, HostPackages) {
    let containers = build_updates(state, true).await;
    let hp = check_host_packages(state).await;
    state.db.setting_set("updates_last_checked_at", &now_rfc3339());
    (containers, hp)
}

pub fn update_interval_hours(state: &AppState) -> u64 {
    state
        .db
        .setting_get("update_check_interval_hours")
        .and_then(|v| v.parse::<u64>().ok())
        .filter(|&v| v <= 168)
        .unwrap_or(DEFAULT_UPDATE_INTERVAL_HOURS)
}

pub fn last_check_at(state: &AppState) -> Option<String> {
    state
        .db
        .setting_get("updates_last_checked_at")
        .filter(|s| !s.is_empty())
        .or_else(|| state.db.setting_get("host_packages_checked_at").filter(|s| !s.is_empty()))
}

pub fn next_check_at(state: &AppState) -> Option<String> {
    let hours = update_interval_hours(state);
    if hours == 0 {
        return None;
    }
    let last = last_check_at(state)?;
    let dt = chrono::DateTime::parse_from_rfc3339(&last).ok()?;
    let next = dt + chrono::Duration::hours(hours as i64);
    Some(next.to_utc().to_rfc3339_opts(chrono::SecondsFormat::Secs, true))
}

/// Background update check scheduler (defaults to every 6 hours, configurable via Settings).
pub async fn run_update_scheduler(state: AppState) {
    // Brief startup delay so HTTP listener binds immediately first.
    tokio::time::sleep(std::time::Duration::from_secs(5)).await;
    loop {
        let hours = update_interval_hours(&state);
        if hours == 0 {
            // Manual-only mode: wait until settings change.
            state.settings_changed.notified().await;
            continue;
        }
        let interval_secs = (hours as i64) * 3600;
        let should_run_now = match last_check_at(&state).and_then(|s| chrono::DateTime::parse_from_rfc3339(&s).ok()) {
            None => true,
            Some(dt) => (chrono::Utc::now() - dt.to_utc()).num_seconds() >= interval_secs,
        };
        if should_run_now {
            tracing::info!(interval_hours = hours, "running scheduled update check");
            let (_containers, hp) = run_full_check(&state).await;
            if host_auto_update_enabled(&state)
                && hp.pending_count > 0
                && util::is_root()
                && !state.host_updating.load(Ordering::SeqCst)
            {
                if let Some(mgr) = detect_package_manager() {
                    tracing::info!(manager = %mgr, pending = hp.pending_count, "auto-applying host OS upgrade");
                    if let Err(e) = launch_host_upgrade(&state, "system", mgr, None).await {
                        tracing::warn!(error = %e.0, "auto host OS upgrade failed to start");
                    }
                }
            }
        }
        let awaiting_assets = crate::self_update::awaiting_release_assets(&state);
        let self_interval = if awaiting_assets { 120 } else { interval_secs };
        let should_check_self = should_run_now
            || match state
                .db
                .setting_get("dsd_self_update_checked_at")
                .and_then(|s| chrono::DateTime::parse_from_rfc3339(&s).ok())
            {
                None => true,
                Some(dt) => (chrono::Utc::now() - dt.to_utc()).num_seconds() >= self_interval,
            };
        if should_check_self {
            // DSD self-update: check GitHub for a newer release alongside the
            // container/host checks, and auto-apply when enabled.
            let st = crate::self_update::check_latest(&state).await;
            if let Some(err) = &st.error {
                tracing::warn!(error = %err, "self-update check failed");
            } else if crate::self_update::auto_update_enabled(&state)
                && st.update_available
                && st.latest_version.as_deref().map(|l| !crate::self_update::is_skipped(&state, l)).unwrap_or(false)
            {
                let latest = st.latest_version.clone().unwrap_or_default();
                tracing::info!(version = %latest, "auto-applying DSD self-update");
                if let Err(e) = crate::self_update::apply_self_update(&state).await {
                    tracing::warn!(error = %e.0, "auto self-update failed");
                }
            }
        }
        let mut sleep_secs = match last_check_at(&state).and_then(|s| chrono::DateTime::parse_from_rfc3339(&s).ok()) {
            Some(dt) => {
                let elapsed = (chrono::Utc::now() - dt.to_utc()).num_seconds().max(0);
                (interval_secs - elapsed).max(30) as u64
            }
            None => interval_secs as u64,
        };
        if crate::self_update::awaiting_release_assets(&state) {
            sleep_secs = sleep_secs.min(120);
        }
        tokio::select! {
            _ = tokio::time::sleep(std::time::Duration::from_secs(sleep_secs)) => {}
            _ = state.settings_changed.notified() => {}
        }
    }
}

fn normalize_digest(d: &str) -> String {
    let after_at = d.rsplit('@').next().unwrap_or(d);
    after_at.trim().trim_start_matches("sha256:").to_ascii_lowercase()
}

/// Inspect the container's image to obtain its registry `RepoDigests` (and Podman's
/// `Digest` field) — NOT the container's local image config ID.
async fn inspect_image_digests(
    state: &AppState,
    runtime_id: &str,
    container_id: &str,
    image_ref: &str,
) -> ApiResult<Vec<String>> {
    let rt = containers::resolve_runtime(state, runtime_id).await?;
    let cpath = format!("/containers/{}/json", containers::enc(container_id));
    let (status, body) = containers::unix_request(&rt.socket, "GET", &cpath, None)
        .await
        .map_err(ApiErr::internal)?;
    if !(200..300).contains(&status) {
        return Err(ApiErr::internal(format!("container inspect HTTP {status}")));
    }
    let cv: serde_json::Value = serde_json::from_slice(&body).map_err(|e| ApiErr::internal(e.to_string()))?;
    let image_id = cv.get("Image").and_then(|x| x.as_str()).unwrap_or("").to_string();
    let image_lookup = if !image_id.is_empty() { image_id.as_str() } else { image_ref };

    let ipath = format!("/images/{}/json", containers::enc(image_lookup));
    let (istatus, ibody) = containers::unix_request(&rt.socket, "GET", &ipath, None)
        .await
        .map_err(ApiErr::internal)?;
    if !(200..300).contains(&istatus) {
        return Err(ApiErr::internal(format!("image inspect HTTP {istatus}")));
    }
    let iv: serde_json::Value = serde_json::from_slice(&ibody).map_err(|e| ApiErr::internal(e.to_string()))?;
    let mut digests = Vec::new();
    if let Some(d) = iv.get("Digest").and_then(|x| x.as_str()).filter(|s| !s.is_empty()) {
        digests.push(d.to_string());
    }
    if let Some(arr) = iv.get("RepoDigests").and_then(|x| x.as_array()) {
        let (reg, repo, _tag, _) = parse_image_ref(image_ref);
        let match_tail = repo.trim_start_matches("library/").to_string();
        // Prefer entries matching this image's repo name first.
        for item in arr.iter().filter_map(|x| x.as_str()) {
            let entry = item.to_string();
            let before_at = entry.split('@').next().unwrap_or("");
            if before_at.contains(&match_tail) || (reg != "docker.io" && before_at.starts_with(&reg)) {
                if let Some(at_pos) = entry.rfind('@') {
                    let dig = entry[at_pos + 1..].to_string();
                    if !digests.contains(&dig) {
                        digests.push(dig);
                    }
                }
            }
        }
        // Fallback: any RepoDigest entry if name matching was inconclusive.
        if digests.is_empty() {
            for item in arr.iter().filter_map(|x| x.as_str()) {
                if let Some(at_pos) = item.rfind('@') {
                    let dig = item[at_pos + 1..].to_string();
                    if !digests.contains(&dig) {
                        digests.push(dig);
                    }
                }
            }
        }
    }
    Ok(digests)
}

pub async fn apply_update(state: &AppState, runtime_id: &str, container_id: &str) -> ApiResult<Message> {
    let containers_now = containers::list_containers(state).await;
    let c = containers_now
        .iter()
        .find(|c| c.runtime_id == runtime_id && (c.id == container_id || c.id.starts_with(container_id) || container_id.starts_with(&c.id)))
        .ok_or_else(|| ApiErr::not_found("container not found"))?
        .clone();

    let updated_id = if let Some(stack) = &c.stack {
        let dir = state.config.stacks_dir.join(stack);
        if dir.exists() {
            containers::pull_image(state, runtime_id, &c.image).await?;
            let meta = crate::compose::read_meta(&dir);
            let (out, ok) = crate::compose::compose_cmd_status(state, &dir, &meta.engine, &meta.owner, &["up", "-d"]).await;
            if !ok {
                return Err(ApiErr::internal(format!("redeploy failed: {out}")));
            }
            c.id.clone()
        } else {
            // Rollback-safe recreate so the newly pulled image is actually used.
            containers::recreate_container(state, runtime_id, &c.id, true).await?
        }
    } else {
        // Standalone container: pull + rollback-safe recreate (restart alone keeps the old image!).
        containers::recreate_container(state, runtime_id, &c.id, true).await?
    };

    // Refresh only this single container's cached digest row instead of all containers.
    let local_digests = inspect_image_digests(state, runtime_id, &updated_id, &c.image)
        .await
        .unwrap_or_default();
    let local = local_digests.first().cloned();
    let remote = remote_manifest_info(state, &c.image).await;
    let avail = match (&remote, local_digests.is_empty()) {
        (Some(r), false) => !local_digests.iter().map(|d| normalize_digest(d)).any(|ld| r.all_digests.contains(&ld)),
        _ => false,
    };
    state.db.put_update(&UpdateInfo {
        runtime_id: runtime_id.to_string(),
        container_id: updated_id,
        name: c.name.clone(),
        image: c.image.clone(),
        engine: c.engine.clone(),
        local_digest: local,
        remote_digest: remote.map(|r| r.top_digest),
        update_available: avail,
        checked_at: Some(now_rfc3339()),
    });
    state.db.audit("operator", "update-apply", &format!("{runtime_id}/{container_id}"));
    Ok(Message { ok: true, message: Some(format!("updated {}", c.name)) })
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct Message {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_refs() {
        assert_eq!(parse_image_ref("nginx"), ("docker.io".into(), "library/nginx".into(), "latest".into(), None));
        assert_eq!(parse_image_ref("nginx:1.27"), ("docker.io".into(), "library/nginx".into(), "1.27".into(), None));
        assert_eq!(parse_image_ref("jellyfin/jellyfin:latest"), ("docker.io".into(), "jellyfin/jellyfin".into(), "latest".into(), None));
        assert_eq!(parse_image_ref("lscr.io/linuxserver/jellyfin:latest"), ("lscr.io".into(), "linuxserver/jellyfin".into(), "latest".into(), None));
        assert_eq!(parse_image_ref("ghcr.io/home-assistant/home-assistant:stable"), ("ghcr.io".into(), "home-assistant/home-assistant".into(), "stable".into(), None));
        assert_eq!(parse_image_ref("localhost:5000/myimg:v2"), ("localhost:5000".into(), "myimg".into(), "v2".into(), None));
        assert_eq!(parse_image_ref("quay.io/org/img@sha256:abc"), ("quay.io".into(), "org/img".into(), "latest".into(), Some("sha256:abc".into())));
    }

    #[test]
    fn split_pull_refs() {
        assert_eq!(split_pull_ref("docker.io/itzg/minecraft-server:latest"), ("docker.io/itzg/minecraft-server".into(), "latest".into()));
        assert_eq!(split_pull_ref("localhost:5000/app"), ("localhost:5000/app".into(), "latest".into()));
        assert_eq!(split_pull_ref("localhost:5000/app:v3"), ("localhost:5000/app".into(), "v3".into()));
        assert_eq!(split_pull_ref("nginx:alpine"), ("nginx".into(), "alpine".into()));
    }

    #[test]
    fn parses_dnf_check_update_output() {
        let sample = "\nbluez.x86_64   5.87-1.el10_3   baseos\nkernel.x86_64  6.12.0-264.28.1.el10_3  baseos\npodman.x86_64  7:6.1.4-4.el10_3  appstream\n\nObsoleting Packages\noldpkg.x86_64  1.0  @System\n";
        assert_eq!(parse_dnf_check_update(sample), 3);
        assert_eq!(parse_dnf_check_update(""), 0);
    }

    #[test]
    fn normalizes_digests() {
        assert_eq!(normalize_digest("docker.io/library/nginx@sha256:ABC123"), "abc123");
        assert_eq!(normalize_digest("sha256:abc123"), "abc123");
    }

    #[test]
    fn host_upgrade_command_mappings() {
        assert_eq!(host_upgrade_command("dnf"), Some(("dnf", vec!["upgrade", "-y"])));
        let apt_cmd = (
            "sh",
            vec!["-c", "DEBIAN_FRONTEND=noninteractive apt-get update && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y"],
        );
        assert_eq!(host_upgrade_command("apt"), Some(apt_cmd.clone()));
        assert_eq!(host_upgrade_command("apt-get"), Some(apt_cmd));
        assert_eq!(host_upgrade_command("pacman"), Some(("pacman", vec!["-Syu", "--noconfirm"])));
        assert_eq!(host_upgrade_command("apk"), Some(("apk", vec!["upgrade", "--no-cache"])));
        assert_eq!(host_upgrade_command("zypper"), Some(("zypper", vec!["-n", "update"])));
        assert_eq!(host_upgrade_command("unknown"), None);
        assert_eq!(host_upgrade_command(""), None);
        assert_eq!(host_upgrade_command("yum"), None);
    }

    #[tokio::test]
    async fn verify_sudo_password_empty_and_test_hook() {
        let err = verify_sudo_password("").await.unwrap_err();
        assert_eq!(err.1, 400);
        assert_eq!(err.0, "sudo password is required");
        // State hook path (no env mutation, no parallel-test race).
        let state = AppState::new(
            std::sync::Arc::new(crate::db::Db::open_in_memory().unwrap()),
            crate::config::Config::default(),
        );
        state.set_test_sudo_password(Some("test-secret".into()));
        assert!(state.verify_sudo_password("test-secret").await.is_ok());
        let err = state.verify_sudo_password("wrong").await.unwrap_err();
        assert_eq!(err.1, 401);
        assert_eq!(err.0, "Invalid sudo password");
        let err = state.verify_sudo_password("").await.unwrap_err();
        assert_eq!(err.1, 400);
        state.set_test_sudo_password(None);
    }

    #[test]
    fn host_auto_update_setting_roundtrip() {
        let state = AppState::new(
            std::sync::Arc::new(crate::db::Db::open_in_memory().unwrap()),
            crate::config::Config::default(),
        );
        assert!(!host_auto_update_enabled(&state));
        set_host_auto_update(&state, true);
        assert!(host_auto_update_enabled(&state));
        assert_eq!(state.db.setting_get("host_auto_update").as_deref(), Some("1"));
        set_host_auto_update(&state, false);
        assert!(!host_auto_update_enabled(&state));
        assert_eq!(state.db.setting_get("host_auto_update").as_deref(), Some("0"));
    }

    #[test]
    fn output_cap_keeps_tail() {
        let mut out = String::new();
        for i in 0..30000 {
            append_capped(&mut out, &format!("line-{i}"));
        }
        assert!(out.len() <= HOST_UPGRADE_OUTPUT_CAP);
        assert!(out.contains("line-29999"));
        assert!(!out.contains("line-0\n"));
    }
}
