use crate::auth::{ApiErr, ApiResult};
use crate::collectors::containers;
use crate::models::*;
use crate::state::AppState;
use crate::util;

pub const DEFAULT_UPDATE_INTERVAL_HOURS: u64 = 6;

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
    for (bin, name) in [("dnf", "dnf"), ("apt", "apt"), ("pacman", "pacman"), ("apk", "apk")] {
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
        Some("apt") => {
            let mut c = tokio::process::Command::new("apt");
            c.env("LC_ALL", "C").args(["list", "--upgradable"]);
            let (out, _err, _ok) = util::run_capture(&mut c, 30).await;
            pending = out.lines().skip(1).filter(|l| l.contains('/')).count() as u32;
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
    let mut out = Vec::new();
    for c in &containers {
        let cached = cached_all
            .iter()
            .find(|u| u.runtime_id == c.runtime_id && u.container_id == c.id);
        if check_remote {
            let remote_info = remote_manifest_info(state, &c.image).await;
            let remote = remote_info.as_ref().map(|r| r.top_digest.clone());
            let local_digests = inspect_image_digests(state, &c.runtime_id, &c.id, &c.image).await.unwrap_or_default();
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
            let checked = Some(now_rfc3339());
            let ui = UpdateInfo {
                runtime_id: c.runtime_id.clone(),
                container_id: c.id.clone(),
                name: c.name.clone(),
                image: c.image.clone(),
                engine: c.engine.clone(),
                local_digest: local,
                remote_digest: remote,
                update_available: avail,
                checked_at: checked,
            };
            state.db.put_update(&ui);
            out.push(ui);
        } else {
            out.push(UpdateInfo {
                runtime_id: c.runtime_id.clone(),
                container_id: c.id.clone(),
                name: c.name.clone(),
                image: c.image.clone(),
                engine: c.engine.clone(),
                local_digest: cached.and_then(|u| u.local_digest.clone()),
                remote_digest: cached.and_then(|u| u.remote_digest.clone()),
                update_available: cached.map(|u| u.update_available).unwrap_or(false),
                checked_at: cached.and_then(|u| u.checked_at.clone()),
            });
        }
    }
    if check_remote {
        state.db.setting_set("updates_last_checked_at", &now_rfc3339());
    }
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
            let _ = run_full_check(&state).await;
        }
        let should_check_self = should_run_now
            || match state
                .db
                .setting_get("dsd_self_update_checked_at")
                .and_then(|s| chrono::DateTime::parse_from_rfc3339(&s).ok())
            {
                None => true,
                Some(dt) => (chrono::Utc::now() - dt.to_utc()).num_seconds() >= interval_secs,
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
        let sleep_secs = match last_check_at(&state).and_then(|s| chrono::DateTime::parse_from_rfc3339(&s).ok()) {
            Some(dt) => {
                let elapsed = (chrono::Utc::now() - dt.to_utc()).num_seconds().max(0);
                (interval_secs - elapsed).max(30) as u64
            }
            None => interval_secs as u64,
        };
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
    let rt = containers::resolve_runtime(state, runtime_id).await?;
    let (repo, tag) = split_pull_ref(&c.image);
    let pull_path = format!("/images/create?fromImage={}&tag={}", urlencoding(&repo), urlencoding(&tag));
    let (status, body) = containers::unix_request(&rt.socket, "POST", &pull_path, None)
        .await
        .map_err(ApiErr::internal)?;
    if !(200..300).contains(&status) {
        return Err(ApiErr::internal(format!("pull HTTP {status}: {}", String::from_utf8_lossy(&body))));
    }
    // If the container is part of a compose stack managed by DSD, redeploy it.
    if let Some(stack) = &c.stack {
        let dir = state.config.stacks_dir.join(stack);
        if dir.exists() {
            let meta = crate::compose::read_meta(&dir);
            let (out, ok) = crate::compose::compose_cmd_status(state, &dir, &meta.engine, &meta.owner, &["up", "-d"]).await;
            if !ok {
                return Err(ApiErr::internal(format!("redeploy failed: {out}")));
            }
        } else {
            containers::container_action(state, runtime_id, &c.id, "restart").await?;
        }
    } else {
        containers::container_action(state, runtime_id, &c.id, "restart").await?;
    }
    // Refresh cached digest for this container
    let _ = build_updates(state, true).await;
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
}
