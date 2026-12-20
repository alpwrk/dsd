//! DSD self-update: check the latest GitHub release, optionally skip a
//! version, and (for admins / auto-update) download, verify and install it.
//!
//! Metadata is persisted in the SQLite `settings` table using the
//! `dsd_*` keys; the in-flight flag lives on [`crate::state::AppState`].

use crate::auth::{ApiErr, ApiResult};
use crate::models::now_rfc3339;
use crate::state::AppState;
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

pub const DEFAULT_REPO: &str = "piskevalee-cpu/dsd";

/// GitHub repo (`owner/name`) taken from `DSD_REPO`, defaulting to upstream.
pub fn repo() -> String {
    std::env::var("DSD_REPO")
        .ok()
        .map(|v| v.trim().trim_matches('/').to_string())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| DEFAULT_REPO.into())
}

/// Base URL of the GitHub REST API (overridable for tests / mirrors).
pub fn api_base() -> String {
    std::env::var("DSD_GITHUB_API_BASE")
        .ok()
        .map(|v| v.trim().trim_end_matches('/').to_string())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| "https://api.github.com".into())
}

fn setting_nonempty(state: &AppState, key: &str) -> Option<String> {
    state.db.setting_get(key).filter(|v| !v.trim().is_empty())
}

/// Whether automatic self-updates are enabled (default off).
pub fn auto_update_enabled(state: &AppState) -> bool {
    state.db.setting_get("dsd_auto_update").map(|v| v == "1").unwrap_or(false)
}

pub fn set_auto_update(state: &AppState, enabled: bool) {
    state.db.setting_set("dsd_auto_update", if enabled { "1" } else { "0" });
}

/// Parse a version string into `(major, minor, patch)`: an optional leading
/// `v`/`V` and any `-prerelease`/`+build` suffix are ignored, missing
/// components count as 0, and non-numeric trailing characters in a component
/// are ignored (e.g. `"3rc1"` parses as 3).
pub fn parse_version(v: &str) -> (u64, u64, u64) {
    let stripped = v.trim().trim_start_matches(['v', 'V']);
    let core = stripped.split(['-', '+']).next().unwrap_or("");
    let mut nums = [0u64; 3];
    for (i, part) in core.split('.').take(3).enumerate() {
        let digits: String = part.chars().take_while(|c| c.is_ascii_digit()).collect();
        nums[i] = digits.parse().unwrap_or(0);
    }
    (nums[0], nums[1], nums[2])
}

/// True when `latest` is a strictly newer version than `current`.
pub fn is_newer(current: &str, latest: &str) -> bool {
    parse_version(latest) > parse_version(current)
}

/// Strip the optional leading `v` for display/storage.
pub fn strip_v(tag: &str) -> String {
    tag.trim().trim_start_matches(['v', 'V']).to_string()
}

/// Release-asset architecture suffix for the running binary.
pub fn asset_arch() -> &'static str {
    match std::env::consts::ARCH {
        "x86_64" => "x86_64",
        "aarch64" => "aarch64",
        "arm" => "armv7",
        other => other,
    }
}

/// Tarball asset file name for a release tag, e.g.
/// `dsd-v0.1.6-linux-x86_64.tar.gz`.
pub fn asset_name(tag: &str, arch: &str) -> String {
    format!("dsd-{}-linux-{}.tar.gz", tag.trim(), arch)
}

/// SHA-256 of `bytes` as lowercase hex.
pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(bytes);
    h.finalize().iter().map(|b| format!("{b:02x}")).collect()
}

/// Extract the expected digest from a `.sha256` file body
/// (`"<hex>  <filename>"` as produced by `sha256sum`, or a bare hex digest).
pub fn parse_sha256_file(text: &str) -> Option<String> {
    let tok = text.split_whitespace().next()?;
    let tok = tok.trim().to_ascii_lowercase();
    if tok.len() == 64 && tok.chars().all(|c| c.is_ascii_hexdigit()) {
        Some(tok)
    } else {
        None
    }
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct SelfUpdateStatus {
    pub current_version: String,
    pub latest_version: Option<String>,
    pub update_available: bool,
    pub release_url: Option<String>,
    pub release_notes: Option<String>,
    pub skipped_version: Option<String>,
    pub auto_update: bool,
    pub updating: bool,
    pub last_checked_at: Option<String>,
    pub error: Option<String>,
}

/// Build the status payload from persisted settings (no network access).
pub fn status_from_db(state: &AppState) -> SelfUpdateStatus {
    let latest = setting_nonempty(state, "dsd_latest_version");
    let ready = state.db.setting_get("dsd_latest_ready").as_deref() == Some("1");
    let update_available = ready
        && latest
            .as_deref()
            .map(|l| is_newer(env!("CARGO_PKG_VERSION"), l))
            .unwrap_or(false);
    SelfUpdateStatus {
        current_version: env!("CARGO_PKG_VERSION").into(),
        latest_version: latest,
        update_available,
        release_url: setting_nonempty(state, "dsd_release_url"),
        release_notes: setting_nonempty(state, "dsd_release_notes"),
        skipped_version: setting_nonempty(state, "dsd_skipped_version"),
        auto_update: auto_update_enabled(state),
        updating: state.updating.load(Ordering::SeqCst),
        last_checked_at: setting_nonempty(state, "dsd_self_update_checked_at"),
        error: None,
    }
}

/// True when the latest seen release is newer than the running binary,
/// but its compiled platform assets were not uploaded yet.
pub fn awaiting_release_assets(state: &AppState) -> bool {
    let Some(latest) = setting_nonempty(state, "dsd_latest_version") else {
        return false;
    };
    is_newer(env!("CARGO_PKG_VERSION"), &latest)
        && state.db.setting_get("dsd_latest_ready").as_deref() != Some("1")
}

pub fn status_value(state: &AppState) -> Value {
    serde_json::to_value(status_from_db(state)).unwrap_or_else(|_| json!({}))
}

/// Parsed subset of a GitHub "latest release" response.
#[derive(Debug, Clone, PartialEq)]
pub struct LatestRelease {
    pub tag: String,
    pub url: String,
    pub notes: String,
    pub draft: bool,
    pub prerelease: bool,
    /// `(asset name, browser_download_url)` pairs for completed assets.
    pub assets: Vec<(String, String)>,
}

impl LatestRelease {
    /// True when this release is published (not draft/prerelease) and has both
    /// the binary tarball and `.sha256` checksum uploaded for `arch`.
    pub fn ready_for_arch(&self, arch: &str) -> bool {
        if self.draft || self.prerelease {
            return false;
        }
        let tarball = asset_name(&self.tag, arch);
        let sha_name = format!("{tarball}.sha256");
        let has_tar = self.assets.iter().any(|(n, u)| n == &tarball && !u.is_empty());
        let has_sha = self.assets.iter().any(|(n, u)| n == &sha_name && !u.is_empty());
        has_tar && has_sha
    }
}

/// Parse a GitHub latest-release JSON body. Returns `None` without a tag.
/// Incomplete/starter or zero-byte assets are excluded so the release is never
/// advertised before its compiled binaries finish uploading.
pub fn parse_latest_release(v: &Value) -> Option<LatestRelease> {
    let tag = v.get("tag_name")?.as_str()?.trim().to_string();
    if tag.is_empty() {
        return None;
    }
    let url = v.get("html_url").and_then(|x| x.as_str()).unwrap_or("").to_string();
    let notes = v.get("body").and_then(|x| x.as_str()).unwrap_or("").to_string();
    let draft = v.get("draft").and_then(|x| x.as_bool()).unwrap_or(false);
    let prerelease = v.get("prerelease").and_then(|x| x.as_bool()).unwrap_or(false);
    let mut assets = Vec::new();
    if let Some(arr) = v.get("assets").and_then(|x| x.as_array()) {
        for a in arr {
            let name = a.get("name").and_then(|x| x.as_str()).unwrap_or("").to_string();
            let dl = a.get("browser_download_url").and_then(|x| x.as_str()).unwrap_or("").to_string();
            let asset_state = a.get("state").and_then(|x| x.as_str()).unwrap_or("uploaded");
            let size = a.get("size").and_then(|x| x.as_u64());
            let complete = !name.is_empty()
                && !dl.is_empty()
                && asset_state == "uploaded"
                && size.map(|s| s > 0).unwrap_or(true);
            if complete {
                assets.push((name, dl));
            }
        }
    }
    Some(LatestRelease { tag, url, notes, draft, prerelease, assets })
}

async fn fetch_latest_release(state: &AppState) -> Result<LatestRelease, String> {
    let url = format!("{}/repos/{}/releases/latest", api_base(), repo());
    let resp = state
        .http
        .get(&url)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("GitHub release check failed: {e}"))?;
    let status = resp.status();
    if !status.is_success() {
        return Err(format!("GitHub release check failed: HTTP {status}"));
    }
    let v: Value = resp.json().await.map_err(|e| format!("invalid GitHub release response: {e}"))?;
    parse_latest_release(&v).ok_or_else(|| "GitHub release response missing tag_name".to_string())
}

/// Persist release metadata (without clearing a previously skipped version).
fn persist_release(state: &AppState, rel: &LatestRelease) {
    let ready = rel.ready_for_arch(asset_arch());
    state.db.setting_set("dsd_latest_version", &strip_v(&rel.tag));
    state.db.setting_set("dsd_latest_tag", &rel.tag);
    state.db.setting_set("dsd_latest_ready", if ready { "1" } else { "0" });
    if !rel.url.is_empty() {
        state.db.setting_set("dsd_release_url", &rel.url);
    }
    state.db.setting_set("dsd_release_notes", &rel.notes);
    state.db.setting_set("dsd_self_update_checked_at", &now_rfc3339());
}

/// Fetch the latest GitHub release, persist its metadata, and return the
/// status payload. Network/format problems are reported in the payload's
/// `error` field (with the last-known metadata kept).
pub async fn check_latest(state: &AppState) -> SelfUpdateStatus {
    match fetch_latest_release(state).await {
        Ok(rel) => {
            persist_release(state, &rel);
            status_from_db(state)
        }
        Err(e) => {
            state.db.setting_set("dsd_self_update_checked_at", &now_rfc3339());
            let mut st = status_from_db(state);
            st.error = Some(e);
            st
        }
    }
}

/// Record `version` as skipped so the auto-updater (and banner) ignore it.
/// Stored without a leading `v` so it compares equal to `latest_version`.
pub fn skip_version(state: &AppState, version: &str) {
    state.db.setting_set("dsd_skipped_version", &strip_v(version));
}

/// True when `latest` equals the skipped version (ignoring a leading `v`).
pub fn is_skipped(state: &AppState, latest: &str) -> bool {
    match setting_nonempty(state, "dsd_skipped_version") {
        Some(s) => strip_v(&s) == strip_v(latest),
        None => false,
    }
}

// ---------------- Apply ----------------

/// RAII guard clearing `updating` on drop, including early returns.
struct UpdatingGuard {
    flag: Arc<AtomicBool>,
}
impl UpdatingGuard {
    fn acquire(state: &AppState) -> ApiResult<Self> {
        state
            .updating
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .map(|_| Self { flag: state.updating.clone() })
            .map_err(|_| ApiErr("self-update already in progress".into(), 409))
    }
}
impl Drop for UpdatingGuard {
    fn drop(&mut self) {
        self.flag.store(false, Ordering::SeqCst);
    }
}

fn download_client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(300))
        .user_agent(format!("DSD/{}", env!("CARGO_PKG_VERSION")))
        .build()
        .unwrap_or_default()
}

async fn download_bytes(client: &reqwest::Client, url: &str) -> ApiResult<Vec<u8>> {
    let resp = client.get(url).send().await.map_err(|e| ApiErr::internal(format!("download failed: {e}")))?;
    if !resp.status().is_success() {
        return Err(ApiErr::internal(format!("download failed: HTTP {}", resp.status())));
    }
    resp.bytes().await.map(|b| b.to_vec()).map_err(|e| ApiErr::internal(format!("download failed: {e}")))
}

/// Detached delayed `systemctl restart dsd.service` (600ms), but only when
/// the unit is actually active (no-op when running manually in a terminal).
fn spawn_delayed_restart() {
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(600)).await;
        let mut check = tokio::process::Command::new("systemctl");
        check.args(["is-active", "dsd.service"]);
        let (_o, _e, active) = crate::util::run_capture(&mut check, 5).await;
        if active {
            let mut cmd = crate::util::maybe_sudo("systemctl", &["restart", "dsd.service"]);
            let _ = cmd.spawn();
        }
    });
}

/// Replace the running binary with `new_binary` atomically: copy to a sibling
/// temp file in the same directory, `chmod 0755`, then `rename` over it.
fn atomically_replace_exe(new_binary: &std::path::Path) -> ApiResult<()> {
    use std::os::unix::fs::PermissionsExt;
    let exe = std::env::current_exe().map_err(|e| ApiErr::internal(format!("cannot locate current exe: {e}")))?;
    let dir = exe.parent().ok_or_else(|| ApiErr::internal("current exe has no parent directory".into()))?;
    let tmp = dir.join(format!(".dsd-new-{}-{}", std::process::id(), uuid::Uuid::new_v4()));
    let cleanup = |tmp: &std::path::Path| {
        let _ = std::fs::remove_file(tmp);
    };
    if let Err(e) = std::fs::copy(new_binary, &tmp) {
        return Err(ApiErr::internal(format!("failed to stage new binary: {e}")));
    }
    if let Err(e) = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o755)) {
        cleanup(&tmp);
        return Err(ApiErr::internal(format!("failed to chmod new binary: {e}")));
    }
    if let Err(e) = std::fs::rename(&tmp, &exe) {
        cleanup(&tmp);
        return Err(ApiErr::internal(format!("failed to replace binary: {e}")));
    }
    Ok(())
}

/// Find the extracted `dsd` binary (archive root, or one level down).
fn find_extracted_binary(dir: &std::path::Path) -> Option<std::path::PathBuf> {
    let direct = dir.join("dsd");
    if direct.is_file() {
        return Some(direct);
    }
    if let Ok(entries) = std::fs::read_dir(dir) {
        for e in entries.flatten() {
            let nested = e.path().join("dsd");
            if nested.is_file() {
                return Some(nested);
            }
        }
    }
    None
}

/// Download, verify and install the latest release, then schedule a restart.
/// `actor` is recorded in the audit log. Concurrent applies get HTTP 409.
pub async fn apply_self_update_as(state: &AppState, actor: &str) -> ApiResult<Value> {
    let _guard = UpdatingGuard::acquire(state)?;

    // Fresh release metadata (also refreshes the persisted status fields).
    let rel = match fetch_latest_release(state).await {
        Ok(r) => {
            persist_release(state, &r);
            r
        }
        Err(e) => return Err(ApiErr::internal(e)),
    };

    let latest = strip_v(&rel.tag);
    if !is_newer(env!("CARGO_PKG_VERSION"), &latest) {
        return Err(ApiErr::bad("no newer DSD release available"));
    }

    let arch = asset_arch();
    if !rel.ready_for_arch(arch) {
        return Err(ApiErr(
            format!("release {} binaries for {arch} are still building — try again shortly", rel.tag),
            409,
        ));
    }

    let tarball = asset_name(&rel.tag, arch);
    let sha_name = format!("{tarball}.sha256");
    let asset_url = |name: &str| -> ApiResult<String> {
        rel.assets
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, u)| u.clone())
            .filter(|u| !u.is_empty())
            .ok_or_else(|| ApiErr(format!("release asset {name} is not uploaded yet"), 409))
    };

    let client = download_client();
    let tarball_url = asset_url(&tarball)?;
    let sha_url = asset_url(&sha_name)?;

    let sha_body = download_bytes(&client, &sha_url).await?;
    let expected = parse_sha256_file(&String::from_utf8_lossy(&sha_body))
        .ok_or_else(|| ApiErr::internal("invalid .sha256 checksum file for release".into()))?;

    let tarball_bytes = download_bytes(&client, &tarball_url).await?;
    let actual = sha256_hex(&tarball_bytes);
    if actual != expected {
        return Err(ApiErr::internal(format!(
            "checksum mismatch for {tarball}: expected {expected}, got {actual}"
        )));
    }

    // Extract + smoke-test in a scratch directory under the system temp dir.
    let work = std::env::temp_dir().join(format!("dsd-self-update-{}-{}", std::process::id(), uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&work).map_err(|e| ApiErr::internal(format!("cannot create temp dir: {e}")))?;
    let result = async {
        let tar_path = work.join(&tarball);
        std::fs::write(&tar_path, &tarball_bytes)
            .map_err(|e| ApiErr::internal(format!("cannot write tarball: {e}")))?;
        let extract_dir = work.join("extract");
        std::fs::create_dir_all(&extract_dir)
            .map_err(|e| ApiErr::internal(format!("cannot create extract dir: {e}")))?;
        let mut tar_cmd = tokio::process::Command::new("tar");
        tar_cmd.arg("-xzf").arg(&tar_path).arg("-C").arg(&extract_dir);
        let (out, err, ok) = crate::util::run_capture(&mut tar_cmd, 60).await;
        if !ok {
            return Err(ApiErr::internal(format!("failed to extract {tarball}: {out}{err}")));
        }
        let binary = find_extracted_binary(&extract_dir)
            .ok_or_else(|| ApiErr::internal(format!("{tarball} did not contain a dsd binary")))?;
        // Smoke-test before touching the installed binary.
        let mut smoke = tokio::process::Command::new(&binary);
        smoke.arg("--version");
        let (out, err, ok) = crate::util::run_capture(&mut smoke, 15).await;
        if !ok {
            return Err(ApiErr::internal(format!("downloaded binary failed --version smoke test: {out}{err}")));
        }
        atomically_replace_exe(&binary)
    }
    .await;
    let _ = std::fs::remove_dir_all(&work);
    result?;

    state.db.audit(actor, "self-update-apply", &latest);
    spawn_delayed_restart();
    Ok(json!({ "ok": true, "restarting": true, "version": latest }))
}

/// Apply using the `system` actor (auto-update path).
pub async fn apply_self_update(state: &AppState) -> ApiResult<Value> {
    apply_self_update_as(state, "system").await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;

    fn test_state() -> AppState {
        AppState::new(
            Arc::new(crate::db::Db::open_in_memory().unwrap()),
            crate::config::Config::default(),
        )
    }

    #[test]
    fn semver_comparison() {
        assert!(is_newer("0.1.5", "0.1.6"));
        assert!(is_newer("0.1.5", "v0.1.6"));
        assert!(is_newer("v0.1.5", "0.2.0"));
        assert!(is_newer("0.9.9", "1.0.0"));
        assert!(is_newer("0.1.9", "0.1.10")); // numeric, not lexicographic
        assert!(is_newer("0.1", "0.1.1"));
        assert!(!is_newer("0.1.6", "0.1.6"));
        assert!(!is_newer("v0.1.6", "0.1.6"));
        assert!(!is_newer("0.1.6", "0.1.5"));
        assert!(!is_newer("1.0.0", "0.9.9"));
        assert!(!is_newer("0.1.6", "0.1.6-rc1")); // same core version
    }

    #[test]
    fn parse_version_shapes() {
        assert_eq!(parse_version("v1.2.3"), (1, 2, 3));
        assert_eq!(parse_version("1.2.3"), (1, 2, 3));
        assert_eq!(parse_version("V1.2"), (1, 2, 0));
        assert_eq!(parse_version(" 1.2.3-rc1+build "), (1, 2, 3));
        assert_eq!(parse_version(""), (0, 0, 0));
        assert_eq!(strip_v("v0.1.6"), "0.1.6");
        assert_eq!(strip_v("0.1.6"), "0.1.6");
    }

    #[test]
    fn asset_names() {
        assert_eq!(asset_name("v0.1.6", "x86_64"), "dsd-v0.1.6-linux-x86_64.tar.gz");
        assert_eq!(asset_name("v0.1.6", "aarch64"), "dsd-v0.1.6-linux-aarch64.tar.gz");
        assert_eq!(asset_name("v0.1.6", "armv7"), "dsd-v0.1.6-linux-armv7.tar.gz");
        assert!(["x86_64", "aarch64", "armv7"].contains(&asset_arch()));
    }

    #[test]
    fn sha256_vectors() {
        // FIPS 180-4 example: SHA-256("abc")
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            parse_sha256_file("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  dsd.tar.gz\n"),
            Some("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad".into())
        );
        assert_eq!(parse_sha256_file("not-a-hash"), None);
        assert_eq!(parse_sha256_file(""), None);
    }

    fn sample_release() -> Value {
        json!({
            "tag_name": "v0.2.0",
            "html_url": "https://github.com/piskevalee-cpu/dsd/releases/tag/v0.2.0",
            "body": "release notes",
            "assets": [
                {"name": "dsd-v0.2.0-linux-x86_64.tar.gz.sha256",
                 "browser_download_url": "https://github.com/piskevalee-cpu/dsd/releases/download/v0.2.0/dsd-v0.2.0-linux-x86_64.tar.gz.sha256"},
                {"name": "dsd-v0.2.0-linux-x86_64.tar.gz",
                 "browser_download_url": "https://github.com/piskevalee-cpu/dsd/releases/download/v0.2.0/dsd-v0.2.0-linux-x86_64.tar.gz"}
            ]
        })
    }

    #[test]
    fn parses_github_release() {
        let rel = parse_latest_release(&sample_release()).unwrap();
        assert_eq!(rel.tag, "v0.2.0");
        assert_eq!(rel.assets.len(), 2);
        assert!(rel.ready_for_arch("x86_64"));
        assert!(!rel.ready_for_arch("aarch64"));
        assert!(parse_latest_release(&json!({ "name": "x" })).is_none());
        let state = test_state();
        persist_release(&state, &rel);
        let st = status_from_db(&state);
        assert_eq!(st.latest_version.as_deref(), Some("0.2.0"));
        assert_eq!(st.release_url.as_deref(), Some(rel.url.as_str()));
        assert_eq!(st.release_notes.as_deref(), Some("release notes"));
        assert!(st.last_checked_at.is_some());
        assert!(!st.auto_update);
        assert!(!st.updating);
        assert!(st.error.is_none());
        assert_eq!(st.update_available, rel.ready_for_arch(asset_arch()));
    }

    #[test]
    fn unready_release_hides_popup_until_assets_uploaded() {
        let state = test_state();
        // Release published on GitHub before CI finished compiling binaries
        let pending = parse_latest_release(&json!({
            "tag_name": "v9.9.9",
            "html_url": "https://github.com/piskevalee-cpu/dsd/releases/tag/v9.9.9",
            "body": "building...",
            "assets": []
        }))
        .unwrap();
        persist_release(&state, &pending);
        assert!(!status_from_db(&state).update_available);
        assert!(awaiting_release_assets(&state));

        // Zero-byte or starter asset still counts as unready
        let arch = asset_arch();
        let tar = asset_name("v9.9.9", arch);
        let partial = parse_latest_release(&json!({
            "tag_name": "v9.9.9",
            "assets": [
                { "name": tar, "browser_download_url": "https://example.com/a", "size": 0, "state": "uploaded" },
                { "name": format!("{tar}.sha256"), "browser_download_url": "https://example.com/b", "size": 80, "state": "uploaded" }
            ]
        }))
        .unwrap();
        assert!(!partial.ready_for_arch(arch));

        // Once both non-empty assets are uploaded, update_available becomes true
        let ready = parse_latest_release(&json!({
            "tag_name": "v9.9.9",
            "assets": [
                { "name": tar, "browser_download_url": "https://example.com/a", "size": 1024, "state": "uploaded" },
                { "name": format!("{tar}.sha256"), "browser_download_url": "https://example.com/b", "size": 80, "state": "uploaded" }
            ]
        }))
        .unwrap();
        persist_release(&state, &ready);
        assert!(status_from_db(&state).update_available);
        assert!(!awaiting_release_assets(&state));

        // Draft/prerelease never advertise as ready
        let draft = parse_latest_release(&json!({
            "tag_name": "v9.9.9",
            "draft": true,
            "assets": [
                { "name": tar, "browser_download_url": "https://example.com/a", "size": 1024, "state": "uploaded" },
                { "name": format!("{tar}.sha256"), "browser_download_url": "https://example.com/b", "size": 80, "state": "uploaded" }
            ]
        }))
        .unwrap();
        assert!(!draft.ready_for_arch(arch));
    }

    #[test]
    fn skipped_and_auto_flags_persist() {
        let state = test_state();
        assert!(!auto_update_enabled(&state));
        set_auto_update(&state, true);
        assert!(auto_update_enabled(&state));
        skip_version(&state, "v0.2.0");
        assert!(is_skipped(&state, "0.2.0"));
        assert!(is_skipped(&state, "v0.2.0"));
        assert!(!is_skipped(&state, "0.2.1"));
        assert_eq!(status_from_db(&state).skipped_version.as_deref(), Some("0.2.0"));
    }
}
