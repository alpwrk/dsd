//! Persistent per-account file manager backend for DSD.
//!
//! Core algorithms adapted in design from `gelenmedya/rustyfiles` (MIT):
//! - Natural alphanumeric sorting with folders-first semantics (`rf-core/src/sort.rs`)
//! - BOM/UTF-8/binary sniffing and boundary-safe text preview loading (`rf-core/src/textload.rs`)
//! - Atomic temp-file + rename writes, `name (2).ext` collision avoidance, and
//!   cross-device copy+remove moves (`rf-linux/src/ops.rs`)

pub mod container;

use crate::auth::{self, ApiErr, ApiResult};
use crate::collectors::users;
use crate::state::AppState;
use crate::util;
use axum::{
    body::Body,
    extract::{Path as AxumPath, Query, State},
    http::{header, HeaderMap, Method, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::HashMap;
use std::io::{Read, Seek, SeekFrom, Write};
use std::os::unix::fs::{FileExt, FileTypeExt, MetadataExt, PermissionsExt};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicI64, AtomicUsize, Ordering as AtomicOrdering};
use std::sync::{Arc, Mutex, OnceLock};

const DEFAULT_MAX_UPLOAD_BYTES: u64 = 1024 * 1024 * 1024 * 1024; // 1 TiB (override via DSD_MAX_UPLOAD_BYTES)
const PREVIEW_MAX_BYTES: usize = 256 * 1024; // 256 KiB
const MAX_STATE_BYTES: usize = 128 * 1024;
const DIR_SIZE_MAX_ENTRIES: usize = 10_000;
const DIR_SIZE_MAX_MS: u64 = 40;
const UPLOAD_WRITE_BUF_BYTES: usize = 4 * 1024 * 1024; // 4 MiB coalesced writes
const DOWNLOAD_READ_BUF_BYTES: usize = 1024 * 1024; // 1 MiB read-ahead chunks
const UPLOAD_SESSION_IDLE_TTL_SECS: i64 = 2 * 3600; // 2h idle (never kills active 50+ GB transfers)
const MAX_CONCURRENT_UPLOAD_SESSIONS: usize = 32;
const MAX_RANGE_INTERVALS: usize = 4096;
pub const DEFAULT_IDLE_TIMEOUT_HOURS: u64 = 3;

#[derive(Clone)]
struct UploadSession {
    owner: String,
    dir: PathBuf,
    tmp_path: PathBuf,
    final_path: PathBuf,
    final_name: String,
    expected_size: u64,
    account: FileAccount,
    file: Arc<std::fs::File>,
    last_activity: Arc<AtomicI64>,
    active_parts: Arc<AtomicUsize>,
    received: Arc<Mutex<Vec<(u64, u64)>>>,
}

struct ActivePartGuard {
    active_parts: Arc<AtomicUsize>,
    last_activity: Arc<AtomicI64>,
}

impl Drop for ActivePartGuard {
    fn drop(&mut self) {
        self.last_activity.store(crate::models::now_ts(), AtomicOrdering::Relaxed);
        self.active_parts.fetch_sub(1, AtomicOrdering::Release);
    }
}

/// Insert `[start, end)` into a sorted, non-overlapping interval list.
/// Returns `Err` if fragmented adversarial writes exceed `MAX_RANGE_INTERVALS`.
fn record_byte_range(ranges: &mut Vec<(u64, u64)>, start: u64, end: u64) -> Result<(), &'static str> {
    if start >= end {
        return Ok(());
    }
    let mut new_start = start;
    let mut new_end = end;
    let mut insert_at = ranges.len();
    let mut remove_start = ranges.len();
    let mut remove_end = ranges.len();

    for (i, &(s, e)) in ranges.iter().enumerate() {
        if e < new_start {
            continue;
        }
        if s > new_end {
            if insert_at == ranges.len() {
                insert_at = i;
            }
            break;
        }
        if remove_start == ranges.len() {
            remove_start = i;
            insert_at = i;
        }
        remove_end = i + 1;
        new_start = new_start.min(s);
        new_end = new_end.max(e);
    }

    if remove_start < remove_end {
        ranges[remove_start] = (new_start, new_end);
        if remove_end > remove_start + 1 {
            ranges.drain(remove_start + 1..remove_end);
        }
        Ok(())
    } else {
        if ranges.len() >= MAX_RANGE_INTERVALS {
            return Err("too many non-contiguous upload slices");
        }
        ranges.insert(insert_at, (new_start, new_end));
        Ok(())
    }
}

fn ranges_cover_all(ranges: &[(u64, u64)], expected_size: u64) -> bool {
    if expected_size == 0 {
        return true;
    }
    ranges.len() == 1 && ranges[0].0 == 0 && ranges[0].1 == expected_size
}

fn upload_sessions() -> &'static Mutex<HashMap<String, UploadSession>> {
    static SESSIONS: OnceLock<Mutex<HashMap<String, UploadSession>>> = OnceLock::new();
    SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn prune_stale_upload_sessions() {
    let now = crate::models::now_ts();
    if let Ok(mut map) = upload_sessions().lock() {
        let expired: Vec<String> = map
            .iter()
            .filter(|(_, s)| {
                s.active_parts.load(AtomicOrdering::Acquire) == 0
                    && now.saturating_sub(s.last_activity.load(AtomicOrdering::Relaxed)) > UPLOAD_SESSION_IDLE_TTL_SECS
            })
            .map(|(k, _)| k.clone())
            .collect();
        for id in expired {
            if let Some(s) = map.remove(&id) {
                let _ = std::fs::remove_file(&s.tmp_path);
            }
        }
    }
}

fn upload_fsync_enabled() -> bool {
    static ENABLED: OnceLock<bool> = OnceLock::new();
    *ENABLED.get_or_init(|| {
        matches!(
            std::env::var("DSD_UPLOAD_FSYNC").ok().as_deref(),
            Some("1") | Some("true") | Some("yes")
        )
    })
}

fn parse_expected_size(headers: &HeaderMap) -> Option<u64> {
    headers
        .get("x-dsd-file-size")
        .or_else(|| headers.get(header::CONTENT_LENGTH))
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<u64>().ok())
}

fn parse_range_header(raw: &str, total_len: u64) -> Option<(u64, u64)> {
    let spec = raw.trim().strip_prefix("bytes=")?;
    if spec.contains(',') || total_len == 0 {
        return None;
    }
    let (start_s, end_s) = spec.split_once('-')?;
    let start_s = start_s.trim();
    let end_s = end_s.trim();
    if start_s.is_empty() {
        let suffix = end_s.parse::<u64>().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = total_len.saturating_sub(suffix);
        return Some((start, total_len - 1));
    }
    let start = start_s.parse::<u64>().ok()?;
    if start >= total_len {
        return None;
    }
    let end = if end_s.is_empty() {
        total_len - 1
    } else {
        end_s.parse::<u64>().ok()?.min(total_len - 1)
    };
    if end < start {
        return None;
    }
    Some((start, end))
}

const SKIP_DIR_SIZE_ROOTS: &[&str] = &["/proc", "/sys", "/dev", "/run", "/snap"];

/// Configured inactivity reset window in hours for the file manager (default 3h).
pub fn file_manager_timeout_hours(state: &AppState) -> u64 {
    state
        .db
        .setting_get("file_manager_idle_timeout_hours")
        .and_then(|s| s.parse::<u64>().ok())
        .filter(|h| (1..=168).contains(h))
        .unwrap_or(DEFAULT_IDLE_TIMEOUT_HOURS)
}

#[inline]
fn is_skipped_dir_root(path: &Path) -> bool {
    SKIP_DIR_SIZE_ROOTS.iter().any(|root| path.starts_with(root))
}

#[inline]
fn is_exact_skipped_dir(path: &Path) -> bool {
    let s = path.as_os_str();
    SKIP_DIR_SIZE_ROOTS.iter().any(|root| s == *root)
}

/// Fast, bounded recursive directory size calculation.
/// Skips pseudo-filesystems and symlinks, uses `d_type` fast path via
/// `DirEntry::file_type()` (never follows symlinks), and stops after a modest
/// entry/time cap so browsing `/` or `/usr` stays instant.
pub fn dir_size_bounded(dir: &Path) -> (u64, bool) {
    if is_skipped_dir_root(dir) {
        return (0, true);
    }
    let started = std::time::Instant::now();
    let max_dur = std::time::Duration::from_millis(DIR_SIZE_MAX_MS);
    let mut stack = vec![dir.to_path_buf()];
    let mut total: u64 = 0;
    let mut visited: usize = 0;
    let mut partial = false;

    while let Some(cur) = stack.pop() {
        if visited >= DIR_SIZE_MAX_ENTRIES || started.elapsed() >= max_dur {
            partial = true;
            break;
        }
        let Ok(rd) = std::fs::read_dir(&cur) else {
            partial = true;
            continue;
        };
        for item in rd.flatten() {
            visited += 1;
            if visited >= DIR_SIZE_MAX_ENTRIES || (visited & 63 == 0 && started.elapsed() >= max_dur) {
                partial = true;
                break;
            }
            let Ok(ft) = item.file_type() else { continue };
            if ft.is_symlink() {
                continue;
            }
            if ft.is_dir() {
                let p = item.path();
                if is_exact_skipped_dir(&p) {
                    partial = true;
                    continue;
                }
                stack.push(p);
            } else if ft.is_file() {
                if let Ok(md) = item.metadata() {
                    total = total.saturating_add(md.len());
                }
            }
        }
    }
    (total, partial)
}

const PROTECTED_DELETE_PATHS: &[&str] = &[
    "/", "/bin", "/boot", "/dev", "/etc", "/home", "/lib", "/lib32", "/lib64", "/opt", "/proc",
    "/root", "/run", "/sbin", "/srv", "/sys", "/tmp", "/usr", "/var",
];

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct FileAccount {
    pub username: String,
    pub uid: u32,
    pub gid: u32,
    pub home: String,
    pub shell: String,
    pub is_default: bool,
    pub has_podman_socket: bool,
    pub accessible: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct FileAccountsResponse {
    pub default_account: String,
    pub is_root: bool,
    pub stacks_dir: String,
    pub accounts: Vec<FileAccount>,
}

#[derive(Debug, Clone, Serialize)]
pub struct FileRootShortcut {
    pub label: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct FileEntry {
    pub name: String,
    pub path: String,
    pub kind: String, // "dir" | "file" | "symlink" | "other"
    pub size: u64,
    pub size_partial: bool,
    pub modified_ms: i64,
    pub mode: u32,
    pub perms: String,
    pub owner: String,
    pub group: String,
    pub is_hidden: bool,
    pub is_symlink: bool,
    pub symlink_target: Option<String>,
    pub ext: String,
    pub mime: String,
    pub is_image: bool,
    pub is_text: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct FileListResponse {
    pub account: String,
    pub current_path: String,
    pub parent_path: Option<String>,
    pub home: String,
    pub roots: Vec<FileRootShortcut>,
    pub entries: Vec<FileEntry>,
    pub total_count: usize,
    pub filtered_count: usize,
    pub total_size_bytes: u64,
    pub max_entry_size: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct FilePreviewResponse {
    pub path: String,
    pub name: String,
    pub kind: String, // "image" | "text" | "binary" | "dir" | "other"
    pub size: u64,
    pub size_partial: bool,
    pub item_count: Option<usize>,
    pub modified_ms: i64,
    pub perms: String,
    pub owner: String,
    pub group: String,
    pub mime: String,
    pub raw_url: String,
    pub download_url: String,
    pub content: Option<String>,
    pub encoding: Option<String>,
    pub truncated: bool,
}

// ---------------------------------------------------------------------------
// Query / Request payloads
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
pub struct ListQuery {
    pub account: Option<String>,
    pub path: Option<String>,
    pub show_hidden: Option<String>,
    pub sort: Option<String>,
    pub dir: Option<String>,
    pub q: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct PathQuery {
    pub account: Option<String>,
    pub path: String,
    pub download: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UploadQuery {
    pub account: Option<String>,
    pub dir: String,
    pub name: String,
    pub overwrite: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct MkdirBody {
    pub account: Option<String>,
    pub path: String,
    pub name: String,
}

#[derive(Debug, Deserialize)]
pub struct RenameBody {
    pub account: Option<String>,
    pub path: String,
    pub new_name: String,
}

#[derive(Debug, Deserialize)]
pub struct MoveCopyBody {
    pub account: Option<String>,
    pub paths: Vec<String>,
    pub destination: String,
}

#[derive(Debug, Deserialize)]
pub struct DeleteBody {
    pub account: Option<String>,
    pub paths: Vec<String>,
}

#[derive(Debug, Deserialize)]
pub struct StateBody {
    pub state: serde_json::Value,
}

// ---------------------------------------------------------------------------
// Helpers: accounts, paths, perms, MIME, natural sort, text sniffing
// ---------------------------------------------------------------------------

fn max_upload_bytes() -> u64 {
    std::env::var("DSD_MAX_UPLOAD_BYTES")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .filter(|v| *v > 0)
        .unwrap_or(DEFAULT_MAX_UPLOAD_BYTES)
}

fn actor_name(user: &Option<crate::models::UserInfo>) -> String {
    user.as_ref().map(|u| u.username.clone()).unwrap_or_else(|| "setup".into())
}

fn state_setting_key(user: &Option<crate::models::UserInfo>) -> String {
    match user {
        Some(u) => format!("file_manager_state:{}", u.username),
        None => "file_manager_state:__setup__".into(),
    }
}

fn build_accounts() -> (String, Vec<FileAccount>) {
    let default_name = auth::host_account_name();
    let host = users::host_users();
    let mut accounts: Vec<FileAccount> = host
        .into_iter()
        .map(|u| {
            let accessible = Path::new(&u.home).is_dir() && std::fs::read_dir(&u.home).is_ok();
            FileAccount {
                is_default: u.username == default_name,
                accessible,
                has_podman_socket: u.has_podman_socket,
                username: u.username,
                uid: u.uid,
                gid: u.gid,
                home: u.home,
                shell: u.shell,
            }
        })
        .collect();

    if !accounts.iter().any(|a| a.username == default_name) {
        let passwd = util::parse_passwd();
        if let Some(p) = passwd.into_iter().find(|e| e.username == default_name) {
            let accessible = Path::new(&p.home).is_dir() && std::fs::read_dir(&p.home).is_ok();
            let has_podman_socket = Path::new(&format!("/run/user/{}/podman/podman.sock", p.uid)).exists();
            accounts.insert(
                0,
                FileAccount {
                    username: p.username,
                    uid: p.uid,
                    gid: p.gid,
                    home: p.home,
                    shell: p.shell,
                    is_default: true,
                    has_podman_socket,
                    accessible,
                },
            );
        } else {
            let fallback_home = std::env::var("HOME")
                .ok()
                .filter(|h| !h.is_empty())
                .unwrap_or_else(|| "/".into());
            accounts.insert(
                0,
                FileAccount {
                    username: default_name.clone(),
                    uid: util::current_uid(),
                    gid: util::current_uid(),
                    home: fallback_home.clone(),
                    shell: "/bin/sh".into(),
                    is_default: true,
                    has_podman_socket: false,
                    accessible: std::fs::read_dir(&fallback_home).is_ok(),
                },
            );
        }
    }

    // Put the default account first, then sort by UID.
    accounts.sort_by(|a, b| match (a.is_default, b.is_default) {
        (true, false) => Ordering::Less,
        (false, true) => Ordering::Greater,
        _ => a.uid.cmp(&b.uid),
    });

    (default_name, accounts)
}

/// Fast single-account resolution that avoids enumerating unrelated users'
/// home directories, SSH keys, systemd linger flags, or `/etc/group`.
/// Preserves the same resolution rules as `build_accounts` + `resolve_account`.
fn resolve_account(requested: Option<&str>) -> ApiResult<FileAccount> {
    let default_name = auth::host_account_name();
    let target = requested
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(default_name.as_str());
    let passwd = util::parse_passwd();
    if let Some(p) = passwd.into_iter().find(|e| e.username == target) {
        let is_default = p.username == default_name;
        let is_human = p.uid == 0 || p.uid >= 1000;
        let shell_ok = p.uid == 0 || (!p.shell.ends_with("nologin") && !p.shell.ends_with("false"));
        if is_default || (is_human && shell_ok) {
            return Ok(FileAccount {
                username: p.username,
                uid: p.uid,
                gid: p.gid,
                home: p.home,
                shell: p.shell,
                is_default,
                has_podman_socket: false,
                accessible: true,
            });
        }
    }
    if target == default_name {
        let fallback_home = std::env::var("HOME")
            .ok()
            .filter(|h| !h.is_empty())
            .unwrap_or_else(|| "/".into());
        let uid = util::current_uid();
        return Ok(FileAccount {
            username: default_name,
            uid,
            gid: uid,
            home: fallback_home,
            shell: "/bin/sh".into(),
            is_default: true,
            has_podman_socket: false,
            accessible: true,
        });
    }
    Err(ApiErr::not_found(&format!("account '{target}' not found")))
}

fn normalize_abs_path(raw: &str, base: &str) -> ApiResult<PathBuf> {
    if raw.contains('\0') {
        return Err(ApiErr::bad("path contains NUL byte"));
    }
    let trimmed = raw.trim();
    let input = if trimmed.is_empty() || trimmed == "~" {
        PathBuf::from(base)
    } else if let Some(rest) = trimmed.strip_prefix("~/") {
        PathBuf::from(base).join(rest)
    } else {
        let p = Path::new(trimmed);
        if p.is_absolute() {
            p.to_path_buf()
        } else {
            PathBuf::from(base).join(p)
        }
    };

    let mut out = PathBuf::new();
    for comp in input.components() {
        match comp {
            Component::Prefix(pfx) => out.push(pfx.as_os_str()),
            Component::RootDir => out.push(comp.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            Component::Normal(seg) => out.push(seg),
        }
    }
    if out.as_os_str().is_empty() {
        out.push("/");
    }
    Ok(out)
}

fn path_to_string(p: &Path) -> String {
    let s = p.to_string_lossy().into_owned();
    if s.is_empty() {
        "/".into()
    } else if s.len() > 1 {
        s.trim_end_matches('/').to_string()
    } else {
        s
    }
}

fn validate_entry_name(raw: &str) -> ApiResult<String> {
    let name = raw.trim();
    if name.is_empty() {
        return Err(ApiErr::bad("name cannot be empty"));
    }
    if name == "." || name == ".." {
        return Err(ApiErr::bad("invalid entry name"));
    }
    if name.contains('/') || name.contains('\\') || name.contains('\0') {
        return Err(ApiErr::bad("name cannot contain path separators or NUL bytes"));
    }
    if name.len() > 255 {
        return Err(ApiErr::bad("name is too long"));
    }
    Ok(name.to_string())
}

fn format_perms(mode: u32, is_dir: bool, is_symlink: bool) -> String {
    let mut buf = [b'-'; 10];
    buf[0] = if is_symlink {
        b'l'
    } else if is_dir {
        b'd'
    } else {
        b'-'
    };
    const CHARS: [u8; 9] = *b"rwxrwxrwx";
    for i in 0..9 {
        if mode & (1 << (8 - i)) != 0 {
            buf[i + 1] = CHARS[i];
        }
    }
    String::from_utf8(buf.to_vec()).expect("perm bytes are ASCII")
}

fn id_maps() -> (HashMap<u32, String>, HashMap<u32, String>) {
    let mut uids = HashMap::new();
    for e in util::parse_passwd() {
        uids.insert(e.uid, e.username);
    }
    let mut gids = HashMap::new();
    if let Ok(content) = std::fs::read_to_string("/etc/group") {
        for line in content.lines() {
            let mut it = line.split(':');
            let Some(name) = it.next() else { continue };
            let _pw = it.next();
            if let Some(gid_s) = it.next() {
                if let Ok(gid) = gid_s.parse::<u32>() {
                    gids.insert(gid, name.to_string());
                }
            }
        }
    }
    (uids, gids)
}

fn ext_of(name: &str, is_dir: bool) -> String {
    if is_dir {
        return String::new();
    }
    match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() && !ext.is_empty() => ext.to_ascii_lowercase(),
        _ => String::new(),
    }
}

fn mime_for_ext(ext: &str) -> &'static str {
    match ext {
        // Safe raster images
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        // Vector image (served with strict CSP sandbox header!)
        "svg" => "image/svg+xml",
        // Text / code / config
        "txt" | "log" | "env" | "conf" | "cfg" | "ini" | "service" | "socket" | "timer"
        | "gitignore" | "gitattributes" | "editorconfig" | "dockerignore" | "nix" | "sh"
        | "bash" | "zsh" | "fish" | "py" | "rs" | "ts" | "tsx" | "js" | "jsx" | "mjs"
        | "cjs" | "css" | "scss" | "sass" | "less" | "sql" | "go" | "c" | "h" | "cpp"
        | "hpp" | "java" | "kt" | "rb" | "php" | "lua" | "Makefile" | "dockerfile" => "text/plain; charset=utf-8",
        "md" | "markdown" => "text/markdown; charset=utf-8",
        "json" | "jsonl" => "application/json; charset=utf-8",
        "yaml" | "yml" => "application/yaml; charset=utf-8",
        "toml" => "application/toml; charset=utf-8",
        "csv" => "text/csv; charset=utf-8",
        "xml" => "application/xml; charset=utf-8",
        "html" | "htm" => "text/html; charset=utf-8",
        // Archives / media / docs
        "pdf" => "application/pdf",
        "zip" => "application/zip",
        "gz" | "tgz" => "application/gzip",
        "tar" => "application/x-tar",
        "xz" => "application/x-xz",
        "zst" => "application/zstd",
        "7z" => "application/x-7z-compressed",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "ogg" => "audio/ogg",
        "wav" => "audio/wav",
        "flac" => "audio/flac",
        "wasm" => "application/wasm",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        _ => "application/octet-stream",
    }
}

fn is_image_ext(ext: &str) -> bool {
    matches!(ext, "png" | "jpg" | "jpeg" | "webp" | "gif" | "avif" | "bmp" | "ico" | "svg")
}

fn is_safe_inline_image(mime: &str) -> bool {
    matches!(
        mime,
        "image/png" | "image/jpeg" | "image/webp" | "image/gif" | "image/avif" | "image/bmp" | "image/x-icon"
    )
}

fn is_likely_text_ext(ext: &str, name: &str) -> bool {
    if matches!(
        ext,
        "txt" | "log" | "md" | "markdown" | "json" | "jsonl" | "yaml" | "yml" | "toml" | "ini"
            | "cfg" | "conf" | "env" | "csv" | "xml" | "html" | "htm" | "css" | "scss" | "js"
            | "mjs" | "cjs" | "jsx" | "ts" | "tsx" | "rs" | "py" | "go" | "c" | "h" | "cpp"
            | "hpp" | "java" | "kt" | "rb" | "php" | "lua" | "sql" | "sh" | "bash" | "zsh"
            | "fish" | "nix" | "service" | "socket" | "timer" | "mount" | "target" | "gitignore"
            | "dockerignore" | "gitattributes" | "editorconfig" | "lock" | "sum"
    ) {
        return true;
    }
    let lower = name.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "dockerfile" | "makefile" | "readme" | "license" | "changelog" | "procfile"
            | "vagrantfile" | "caddyfile" | ".bashrc" | ".zshrc" | ".profile" | ".env"
            | "authorized_keys" | "known_hosts" | "hosts" | "fstab" | "crontab"
    )
}

/// Natural alphanumeric comparator adapted from `rustyfiles/crates/rf-core/src/sort.rs`.
/// Compares digit runs by numeric value (`file2` < `file10`) and text ASCII-case-insensitively.
pub fn natural_cmp(a: &str, b: &str) -> Ordering {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    let (mut i, mut j) = (0usize, 0usize);
    while i < ab.len() && j < bb.len() {
        let ac = ab[i];
        let bc = bb[j];
        if ac.is_ascii_digit() && bc.is_ascii_digit() {
            let mut ai = i;
            while ai < ab.len() && ab[ai] == b'0' {
                ai += 1;
            }
            let mut ae = ai;
            while ae < ab.len() && ab[ae].is_ascii_digit() {
                ae += 1;
            }
            let mut bi = j;
            while bi < bb.len() && bb[bi] == b'0' {
                bi += 1;
            }
            let mut be = bi;
            while be < bb.len() && bb[be].is_ascii_digit() {
                be += 1;
            }
            let alen = ae - ai;
            let blen = be - bi;
            if alen != blen {
                return alen.cmp(&blen);
            }
            let ord = ab[ai..ae].cmp(&bb[bi..be]);
            if ord != Ordering::Equal {
                return ord;
            }
            // Equal numeric value; prefer fewer leading zeros deterministically.
            let az = ai - i;
            let bz = bi - j;
            if az != bz {
                return az.cmp(&bz);
            }
            i = ae;
            j = be;
        } else {
            let ord = ac.to_ascii_lowercase().cmp(&bc.to_ascii_lowercase());
            if ord != Ordering::Equal {
                return ord;
            }
            i += 1;
            j += 1;
        }
    }
    ab.len().cmp(&bb.len()).then_with(|| a.cmp(b))
}

fn sort_entries(entries: &mut [FileEntry], key: &str, dir: &str) {
    let desc = dir.eq_ignore_ascii_case("desc");
    entries.sort_by(|a, b| {
        // Folders always come first (like rustyfiles SortSpec default).
        let a_dir = a.kind == "dir";
        let b_dir = b.kind == "dir";
        if a_dir != b_dir {
            return if a_dir { Ordering::Less } else { Ordering::Greater };
        }
        let primary = match key {
            "modified" => a.modified_ms.cmp(&b.modified_ms),
            "size" => a.size.cmp(&b.size),
            "type" => a.ext.cmp(&b.ext),
            _ => Ordering::Equal,
        };
        if matches!(key, "modified" | "size" | "type") {
            let d = if desc { primary.reverse() } else { primary };
            d.then_with(|| natural_cmp(&a.name, &b.name))
        } else {
            let d = natural_cmp(&a.name, &b.name);
            if desc { d.reverse() } else { d }
        }
    });
}

/// Sniff encoding and decode a preview byte buffer safely, adapted from
/// `rustyfiles/crates/rf-core/src/textload.rs`. Returns `None` if binary.
#[cfg(test)]
pub fn sniff_and_decode_text(bytes: &[u8]) -> Option<(String, &'static str)> {
    if bytes.is_empty() {
        return Some((String::new(), "UTF-8"));
    }
    // UTF-8 BOM
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        let rest = &bytes[3..];
        return decode_utf8_prefix(rest).map(|s| (s, "UTF-8 BOM"));
    }
    // UTF-16 BOM
    if bytes.starts_with(&[0xFF, 0xFE]) {
        return Some((decode_utf16(&bytes[2..], true), "UTF-16LE"));
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        return Some((decode_utf16(&bytes[2..], false), "UTF-16BE"));
    }
    // Binary sniff: NUL bytes in first 8 KiB
    let sample = &bytes[..bytes.len().min(8192)];
    if sample.contains(&0) {
        return None;
    }
    // Valid UTF-8 (allowing incomplete trailing char at truncation boundary)
    if let Some(s) = decode_utf8_prefix(bytes) {
        return Some((s, "UTF-8"));
    }
    // Reject if too many non-printable control bytes
    let ctrl = sample
        .iter()
        .filter(|&&b| b < 0x20 && !matches!(b, b'\n' | b'\r' | b'\t' | 0x0C))
        .count();
    if ctrl * 20 > sample.len() {
        return None;
    }
    Some((String::from_utf8_lossy(bytes).into_owned(), "ISO-8859-1"))
}

/// Owned variant of [`sniff_and_decode_text`] that avoids copying up to
/// 256 KiB when the buffer is already valid UTF-8.
fn sniff_and_decode_text_owned(mut bytes: Vec<u8>) -> Option<(String, &'static str)> {
    if bytes.is_empty() {
        return Some((String::new(), "UTF-8"));
    }
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        bytes.drain(..3);
        return decode_utf8_prefix_owned(bytes).map(|s| (s, "UTF-8 BOM"));
    }
    if bytes.starts_with(&[0xFF, 0xFE]) {
        return Some((decode_utf16(&bytes[2..], true), "UTF-16LE"));
    }
    if bytes.starts_with(&[0xFE, 0xFF]) {
        return Some((decode_utf16(&bytes[2..], false), "UTF-16BE"));
    }
    let sample = &bytes[..bytes.len().min(8192)];
    if sample.contains(&0) {
        return None;
    }
    match String::from_utf8(bytes) {
        Ok(s) => Some((s, "UTF-8")),
        Err(e) => {
            let err = e.utf8_error();
            let raw = e.into_bytes();
            if err.error_len().is_none() && raw.len() - err.valid_up_to() < 4 {
                let mut trimmed = raw;
                trimmed.truncate(err.valid_up_to());
                return String::from_utf8(trimmed).ok().map(|s| (s, "UTF-8"));
            }
            let sample = &raw[..raw.len().min(8192)];
            let ctrl = sample
                .iter()
                .filter(|&&b| b < 0x20 && !matches!(b, b'\n' | b'\r' | b'\t' | 0x0C))
                .count();
            if ctrl * 20 > sample.len() {
                return None;
            }
            Some((String::from_utf8_lossy(&raw).into_owned(), "ISO-8859-1"))
        }
    }
}

fn decode_utf8_prefix_owned(bytes: Vec<u8>) -> Option<String> {
    match String::from_utf8(bytes) {
        Ok(s) => Some(s),
        Err(e) => {
            let err = e.utf8_error();
            let mut raw = e.into_bytes();
            if err.error_len().is_none() && raw.len() - err.valid_up_to() < 4 {
                raw.truncate(err.valid_up_to());
                String::from_utf8(raw).ok()
            } else {
                None
            }
        }
    }
}

#[cfg(test)]
fn decode_utf8_prefix(bytes: &[u8]) -> Option<String> {
    match std::str::from_utf8(bytes) {
        Ok(s) => Some(s.to_string()),
        Err(e) if e.error_len().is_none() && bytes.len() - e.valid_up_to() < 4 => {
            Some(std::str::from_utf8(&bytes[..e.valid_up_to()]).ok()?.to_string())
        }
        Err(_) => None,
    }
}

fn decode_utf16(bytes: &[u8], le: bool) -> String {
    let u16s: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|c| if le { u16::from_le_bytes([c[0], c[1]]) } else { u16::from_be_bytes([c[0], c[1]]) })
        .collect();
    String::from_utf16_lossy(&u16s)
}

/// `name (2).ext`, `name (3).ext`... collision avoidance adapted from `rustyfiles/crates/rf-linux/src/ops.rs`.
pub fn free_name(dir: &Path, name: &str, is_dir: bool) -> PathBuf {
    let candidate0 = dir.join(name);
    if std::fs::symlink_metadata(&candidate0).is_err() {
        return candidate0;
    }
    let (stem, ext) = if is_dir {
        (name, "")
    } else {
        match name.rfind('.') {
            Some(i) if i > 0 => (&name[..i], &name[i + 1..]),
            _ => (name, ""),
        }
    };
    for n in 2..100_000 {
        let cand = if ext.is_empty() {
            format!("{stem} ({n})")
        } else {
            format!("{stem} ({n}).{ext}")
        };
        let p = dir.join(cand);
        if std::fs::symlink_metadata(&p).is_err() {
            return p;
        }
    }
    candidate0
}

/// Best-effort chown when running as root and operating inside another account's home.
fn maybe_chown_for_account(path: &Path, acct: &FileAccount, target_dir: &Path) {
    if !util::is_root() {
        return;
    }
    let home = Path::new(&acct.home);
    if home == Path::new("/") || !target_dir.starts_with(home) {
        return;
    }
    let spec = format!("{}:{}", acct.uid, acct.gid);
    let _ = std::process::Command::new("chown")
        .arg("--")
        .arg(&spec)
        .arg(path)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status();
}

fn copy_recursive(src: &Path, dst: &Path) -> std::io::Result<()> {
    let md = std::fs::symlink_metadata(src)?;
    if md.file_type().is_symlink() {
        let target = std::fs::read_link(src)?;
        if std::fs::symlink_metadata(dst).is_ok() {
            std::fs::remove_file(dst)?;
        }
        std::os::unix::fs::symlink(target, dst)?;
        return Ok(());
    }
    if md.is_dir() {
        if dst.starts_with(src) && dst != src {
            return Err(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "cannot copy a folder into itself",
            ));
        }
        std::fs::create_dir_all(dst)?;
        let _ = std::fs::set_permissions(dst, std::fs::Permissions::from_mode(md.mode() & 0o7777));
        for entry in std::fs::read_dir(src)? {
            let entry = entry?;
            let child_dst = dst.join(entry.file_name());
            copy_recursive(&entry.path(), &child_dst)?;
        }
        return Ok(());
    }
    // Regular file: atomic sibling temp file + rename
    let parent = dst.parent().unwrap_or_else(|| Path::new("/"));
    let tmp = parent.join(format!(".dsd-copy-{}.part", uuid::Uuid::new_v4()));
    let res = (|| -> std::io::Result<()> {
        let mut from = std::fs::File::open(src)?;
        let mut to = std::fs::File::create(&tmp)?;
        std::io::copy(&mut from, &mut to)?;
        let _ = to.set_permissions(std::fs::Permissions::from_mode(md.mode() & 0o7777));
        to.sync_all().ok();
        drop(to);
        std::fs::rename(&tmp, dst)?;
        Ok(())
    })();
    if res.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    res
}

fn move_path(src: &Path, dst: &Path) -> std::io::Result<()> {
    if src == dst {
        return Ok(());
    }
    let src_md = std::fs::symlink_metadata(src)?;
    if src_md.is_dir() && dst.starts_with(src) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "cannot move a folder into itself",
        ));
    }
    match std::fs::rename(src, dst) {
        Ok(()) => Ok(()),
        Err(e) if e.raw_os_error() == Some(18) /* EXDEV */ => {
            copy_recursive(src, dst)?;
            if src_md.is_dir() {
                std::fs::remove_dir_all(src)?;
            } else {
                std::fs::remove_file(src)?;
            }
            Ok(())
        }
        Err(e) => Err(e),
    }
}

fn url_encode_component(s: &str) -> String {
    url::form_urlencoded::byte_serialize(s.as_bytes()).collect()
}

fn sanitize_header_filename(name: &str) -> String {
    name.chars()
        .map(|c| match c {
            '"' | '\\' | '\r' | '\n' => '_',
            c if c.is_control() => '_',
            c => c,
        })
        .collect()
}

fn build_roots(acct: &FileAccount, cfg: &crate::config::Config) -> Vec<FileRootShortcut> {
    let mut roots = vec![FileRootShortcut {
        label: "Home".into(),
        path: acct.home.clone(),
    }];
    let stacks = cfg.stacks_dir.canonicalize().unwrap_or_else(|_| cfg.stacks_dir.clone());
    if stacks.is_dir() {
        let sp = path_to_string(&stacks);
        if sp != acct.home {
            roots.push(FileRootShortcut {
                label: "Stacks".into(),
                path: sp,
            });
        }
    }
    for (label, p) in [("Srv", "/srv"), ("Opt", "/opt"), ("Root", "/")] {
        if Path::new(p).is_dir() && !roots.iter().any(|r| r.path == p) {
            roots.push(FileRootShortcut {
                label: label.into(),
                path: p.into(),
            });
        }
    }
    roots
}

fn io_err_to_api(e: std::io::Error, ctx: &str) -> ApiErr {
    if e.raw_os_error() == Some(28) {
        return ApiErr(format!("{ctx}: insufficient disk space"), 507);
    }
    match e.kind() {
        std::io::ErrorKind::NotFound => ApiErr::not_found(&format!("{ctx}: not found")),
        std::io::ErrorKind::PermissionDenied => ApiErr(format!("{ctx}: permission denied"), 403),
        std::io::ErrorKind::AlreadyExists => ApiErr(format!("{ctx}: already exists"), 409),
        std::io::ErrorKind::InvalidInput => ApiErr::bad(&format!("{ctx}: {e}")),
        _ => ApiErr::internal(format!("{ctx}: {e}")),
    }
}

fn modified_ms_of(md: &std::fs::Metadata) -> i64 {
    md.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn build_entry(
    full_path: &Path,
    name: &str,
    uids: &HashMap<u32, String>,
    gids: &HashMap<u32, String>,
) -> Option<FileEntry> {
    let lmd = std::fs::symlink_metadata(full_path).ok()?;
    let is_symlink = lmd.file_type().is_symlink();
    let symlink_target = if is_symlink {
        std::fs::read_link(full_path).ok().map(|p| p.to_string_lossy().into_owned())
    } else {
        None
    };
    let effective_md = if is_symlink {
        std::fs::metadata(full_path).ok()
    } else {
        None
    };
    let md_ref = effective_md.as_ref().unwrap_or(&lmd);
    let ft = md_ref.file_type();
    let is_dir = ft.is_dir();
    let kind = if is_dir {
        "dir"
    } else if ft.is_file() {
        "file"
    } else if is_symlink {
        "symlink"
    } else if ft.is_block_device() || ft.is_char_device() || ft.is_fifo() || ft.is_socket() {
        "other"
    } else {
        "other"
    };
    let ext = ext_of(name, is_dir);
    let mime = if is_dir {
        "inode/directory"
    } else {
        mime_for_ext(&ext)
    };
    let mode = lmd.mode();
    let path_str = path_to_string(full_path);
    let uid = lmd.uid();
    let gid = lmd.gid();
    let (size, size_partial) = if is_dir && !is_symlink {
        dir_size_bounded(full_path)
    } else if is_dir {
        (0, false)
    } else {
        (md_ref.len(), false)
    };
    Some(FileEntry {
        name: name.to_string(),
        path: path_str,
        kind: kind.into(),
        size,
        size_partial,
        modified_ms: modified_ms_of(md_ref),
        mode,
        perms: format_perms(mode, is_dir, is_symlink),
        owner: uids.get(&uid).cloned().unwrap_or_else(|| uid.to_string()),
        group: gids.get(&gid).cloned().unwrap_or_else(|| gid.to_string()),
        is_hidden: name.starts_with('.'),
        is_symlink,
        symlink_target,
        is_image: !is_dir && is_image_ext(&ext),
        is_text: !is_dir && is_likely_text_ext(&ext, name),
        ext,
        mime: mime.into(),
    })
}

// ---------------------------------------------------------------------------
// HTTP Handlers
// ---------------------------------------------------------------------------

pub async fn accounts(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> ApiResult<Json<FileAccountsResponse>> {
    state.require(&headers, "operator")?;
    let (default_account, accounts) = build_accounts();
    let stacks_dir = state
        .config
        .stacks_dir
        .canonicalize()
        .unwrap_or_else(|_| state.config.stacks_dir.clone());
    Ok(Json(FileAccountsResponse {
        default_account,
        is_root: util::is_root(),
        stacks_dir: path_to_string(&stacks_dir),
        accounts,
    }))
}

pub async fn list(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<ListQuery>,
) -> ApiResult<Json<FileListResponse>> {
    state.require(&headers, "operator")?;
    let acct = resolve_account(q.account.as_deref())?;
    let target = normalize_abs_path(q.path.as_deref().unwrap_or(&acct.home), &acct.home)?;
    let show_hidden = matches!(q.show_hidden.as_deref(), Some("1") | Some("true") | Some("yes"));
    let sort_key = q.sort.as_deref().unwrap_or("name");
    let sort_dir = q.dir.as_deref().unwrap_or("asc");
    let filter_q = q.q.as_deref().unwrap_or("").trim().to_ascii_lowercase();

    let current_path = path_to_string(&target);
    let parent_path = if current_path == "/" {
        None
    } else {
        target.parent().map(path_to_string)
    };
    let roots = build_roots(&acct, &state.config);
    let sort_key_owned = sort_key.to_string();
    let sort_dir_owned = sort_dir.to_string();
    let acct_username = acct.username;
    let acct_home = acct.home;

    // Offload synchronous directory traversal & bounded dir sizing so the async
    // runtime (WS telemetry, HTTP API) is never stalled by slow filesystems.
    let (current_path, entries, total_count, filtered_count, total_size_bytes, max_entry_size) =
        tokio::task::spawn_blocking(move || -> ApiResult<_> {
            let (uids, gids) = id_maps();
            let rd = std::fs::read_dir(&target).map_err(|e| io_err_to_api(e, &current_path))?;
            let mut entries: Vec<FileEntry> = Vec::new();
            let mut total_count = 0usize;
            for item in rd.flatten() {
                let fname = item.file_name();
                let name = fname.to_string_lossy();
                if !show_hidden && name.starts_with('.') {
                    continue;
                }
                if !filter_q.is_empty() && !name.to_ascii_lowercase().contains(&filter_q) {
                    total_count += 1;
                    continue;
                }
                if let Some(entry) = build_entry(&item.path(), &name, &uids, &gids) {
                    total_count += 1;
                    entries.push(entry);
                }
            }
            sort_entries(&mut entries, &sort_key_owned, &sort_dir_owned);
            let filtered_count = entries.len();
            let total_size_bytes: u64 = entries.iter().fold(0u64, |acc, e| acc.saturating_add(e.size));
            let max_entry_size: u64 = entries.iter().map(|e| e.size).max().unwrap_or(0);
            Ok((current_path, entries, total_count, filtered_count, total_size_bytes, max_entry_size))
        })
        .await
        .map_err(|e| ApiErr::internal(format!("list task failed: {e}")))??;

    Ok(Json(FileListResponse {
        account: acct_username,
        current_path,
        parent_path,
        home: acct_home,
        roots,
        entries,
        total_count,
        filtered_count,
        total_size_bytes,
        max_entry_size,
    }))
}

pub async fn preview(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<PathQuery>,
) -> ApiResult<Json<FilePreviewResponse>> {
    state.require(&headers, "operator")?;
    let acct = resolve_account(q.account.as_deref())?;
    let target = normalize_abs_path(&q.path, &acct.home)?;
    let path_str = path_to_string(&target);
    let md = std::fs::metadata(&target).map_err(|e| io_err_to_api(e, &path_str))?;
    let lmd = std::fs::symlink_metadata(&target).unwrap_or_else(|_| md.clone());
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "/".into());
    let (uid_name, gid_name) = util::lookup_uid_gid_names(lmd.uid(), lmd.gid());
    let owner = uid_name.unwrap_or_else(|| lmd.uid().to_string());
    let group = gid_name.unwrap_or_else(|| lmd.gid().to_string());
    let is_dir = md.is_dir();
    let perms = format_perms(lmd.mode(), is_dir, lmd.file_type().is_symlink());
    let ext = ext_of(&name, is_dir);
    let mime = if is_dir { "inode/directory" } else { mime_for_ext(&ext) };
    let enc_acct = url_encode_component(&acct.username);
    let enc_path = url_encode_component(&path_str);
    let raw_url = format!("/api/files/raw?account={enc_acct}&path={enc_path}");
    let download_url = format!("{raw_url}&download=1");

    if is_dir {
        let (dir_bytes, size_partial) = dir_size_bounded(&target);
        let item_count = std::fs::read_dir(&target).ok().map(|rd| rd.count());
        return Ok(Json(FilePreviewResponse {
            path: path_str,
            name,
            kind: "dir".into(),
            size: dir_bytes,
            size_partial,
            item_count,
            modified_ms: modified_ms_of(&md),
            perms,
            owner,
            group,
            mime: mime.into(),
            raw_url,
            download_url,
            content: None,
            encoding: None,
            truncated: false,
        }));
    }

    if is_image_ext(&ext) {
        return Ok(Json(FilePreviewResponse {
            path: path_str,
            name,
            kind: "image".into(),
            size: md.len(),
            size_partial: false,
            item_count: None,
            modified_ms: modified_ms_of(&md),
            perms,
            owner,
            group,
            mime: mime.into(),
            raw_url,
            download_url,
            content: None,
            encoding: None,
            truncated: false,
        }));
    }

    if !md.is_file() {
        return Ok(Json(FilePreviewResponse {
            path: path_str,
            name,
            kind: "other".into(),
            size: md.len(),
            size_partial: false,
            item_count: None,
            modified_ms: modified_ms_of(&md),
            perms,
            owner,
            group,
            mime: mime.into(),
            raw_url,
            download_url,
            content: None,
            encoding: None,
            truncated: false,
        }));
    }

    let f = std::fs::File::open(&target).map_err(|e| io_err_to_api(e, &path_str))?;
    let to_read = (md.len() as usize).min(PREVIEW_MAX_BYTES + 1);
    let mut buf = Vec::with_capacity(to_read);
    let n = f
        .take(to_read as u64)
        .read_to_end(&mut buf)
        .map_err(|e| io_err_to_api(e, &path_str))?;
    let truncated = md.len() as usize > PREVIEW_MAX_BYTES || n > PREVIEW_MAX_BYTES;
    if buf.len() > PREVIEW_MAX_BYTES {
        buf.truncate(PREVIEW_MAX_BYTES);
    }

    match sniff_and_decode_text_owned(buf) {
        Some((content, encoding)) => Ok(Json(FilePreviewResponse {
            path: path_str,
            name,
            kind: "text".into(),
            size: md.len(),
            size_partial: false,
            item_count: None,
            modified_ms: modified_ms_of(&md),
            perms,
            owner,
            group,
            mime: mime.into(),
            raw_url,
            download_url,
            content: Some(content),
            encoding: Some(encoding.into()),
            truncated,
        })),
        None => Ok(Json(FilePreviewResponse {
            path: path_str,
            name,
            kind: "binary".into(),
            size: md.len(),
            size_partial: false,
            item_count: None,
            modified_ms: modified_ms_of(&md),
            perms,
            owner,
            group,
            mime: mime.into(),
            raw_url,
            download_url,
            content: None,
            encoding: None,
            truncated: false,
        })),
    }
}

pub async fn raw(
    State(state): State<AppState>,
    method: Method,
    headers: HeaderMap,
    Query(q): Query<PathQuery>,
) -> Response {
    if let Err(e) = state.require(&headers, "operator") {
        return e.into_response();
    }
    let acct = match resolve_account(q.account.as_deref()) {
        Ok(a) => a,
        Err(e) => return e.into_response(),
    };
    let target = match normalize_abs_path(&q.path, &acct.home) {
        Ok(p) => p,
        Err(e) => return e.into_response(),
    };
    let path_str = path_to_string(&target);
    let md = match tokio::fs::metadata(&target).await {
        Ok(m) => m,
        Err(e) => return io_err_to_api(e, &path_str).into_response(),
    };
    if !md.is_file() {
        return ApiErr::bad("not a regular file").into_response();
    }
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| "file".into());
    let force_download = matches!(q.download.as_deref(), Some("1") | Some("true") | Some("yes"));

    let total_len = md.len();
    let mtime_secs = md.mtime();
    let mtime_nsec = md.mtime_nsec();
    let etag = format!("\"{:x}-{:x}-{:x}-{:x}\"", md.ino(), total_len, mtime_secs, mtime_nsec);
    let last_modified = chrono::DateTime::<chrono::Utc>::from_timestamp(mtime_secs, 0)
        .map(|dt| dt.format("%a, %d %b %Y %H:%M:%S GMT").to_string());

    stream_file_with_meta(
        method == Method::HEAD,
        Some(etag),
        last_modified,
        total_len,
        &name,
        &headers,
        force_download,
        move || std::fs::File::open(&target).map_err(|e| io_err_to_api(e, &path_str)),
        |file, start| file.seek(SeekFrom::Start(start)).map(|_| ()),
    )
}

fn stream_file<R: Read + Send + 'static>(
    file: R,
    total_len: u64,
    name: &str,
    headers: &HeaderMap,
    force_download: bool,
    seek: impl FnOnce(&mut R, u64) -> std::io::Result<()> + Send + 'static,
) -> Response {
    let mut file = Some(file);
    stream_file_with_meta(
        false,
        None,
        None,
        total_len,
        name,
        headers,
        force_download,
        move || file.take().ok_or_else(|| ApiErr::internal("file already consumed".into())),
        seek,
    )
}

#[allow(clippy::too_many_arguments)]
fn stream_file_with_meta<R: Read + Send + 'static>(
    is_head: bool,
    etag: Option<String>,
    last_modified: Option<String>,
    total_len: u64,
    name: &str,
    headers: &HeaderMap,
    force_download: bool,
    open_reader: impl FnOnce() -> Result<R, ApiErr>,
    seek: impl FnOnce(&mut R, u64) -> std::io::Result<()> + Send + 'static,
) -> Response {
    let mime = mime_for_ext(&ext_of(name, false));
    // Honor If-Range so resumable 50+ GB downloads never splice bytes from a modified file.
    let if_range_matches = headers
        .get(header::IF_RANGE)
        .and_then(|v| v.to_str().ok())
        .map(|val| {
            let trimmed = val.trim();
            etag.as_deref() == Some(trimmed) || last_modified.as_deref() == Some(trimmed)
        })
        .unwrap_or(true);

    let range = if if_range_matches {
        headers
            .get(header::RANGE)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| parse_range_header(s, total_len))
    } else {
        None
    };
    if if_range_matches && headers.contains_key(header::RANGE) && range.is_none() && total_len > 0 {
        let mut resp = Response::builder()
            .status(StatusCode::RANGE_NOT_SATISFIABLE)
            .header(header::CONTENT_RANGE, format!("bytes */{total_len}"));
        if let Some(tag) = &etag {
            resp = resp.header(header::ETAG, tag);
        }
        return resp
            .body(Body::empty())
            .unwrap_or_else(|e| ApiErr::internal(format!("response build failed: {e}")).into_response());
    }
    let (start, end) = range.unwrap_or((0, total_len.saturating_sub(1)));
    let content_len = if total_len == 0 { 0 } else { end - start + 1 };

    let safe_name = sanitize_header_filename(name);
    let cache_ctrl = if force_download || !is_safe_inline_image(mime) {
        "private, no-transform"
    } else {
        "private, max-age=60"
    };
    let mut builder = Response::builder()
        .status(if range.is_some() { StatusCode::PARTIAL_CONTENT } else { StatusCode::OK })
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_LENGTH, content_len)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::CACHE_CONTROL, cache_ctrl);
    if let Some(tag) = &etag {
        builder = builder.header(header::ETAG, tag);
    }
    if let Some(lm) = &last_modified {
        builder = builder.header(header::LAST_MODIFIED, lm);
    }
    if range.is_some() {
        builder = builder.header(header::CONTENT_RANGE, format!("bytes {start}-{end}/{total_len}"));
    }

    if force_download {
        builder = builder.header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{safe_name}\""),
        );
    } else if mime == "image/svg+xml" {
        builder = builder
            .header(header::CONTENT_SECURITY_POLICY, "default-src 'none'; style-src 'unsafe-inline'; sandbox")
            .header(header::CONTENT_DISPOSITION, format!("inline; filename=\"{safe_name}\""));
    } else if is_safe_inline_image(mime) {
        builder = builder.header(
            header::CONTENT_DISPOSITION,
            format!("inline; filename=\"{safe_name}\""),
        );
    } else {
        builder = builder.header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{safe_name}\""),
        );
    }

    // Short-circuit HEAD without opening the file or spawning a blocking reader task.
    if is_head {
        return builder.body(Body::empty()).unwrap_or_else(|e| {
            ApiErr::internal(format!("response build failed: {e}")).into_response()
        });
    }

    let file = match open_reader() {
        Ok(f) => f,
        Err(e) => return e.into_response(),
    };

    // Dedicated read-ahead blocking task feeding zero-copy 1 MiB chunks overlapped with socket writes.
    let (tx, rx) = tokio::sync::mpsc::channel::<Result<axum::body::Bytes, std::io::Error>>(8);
    tokio::task::spawn_blocking(move || {
        let mut f = file;
        if start > 0 {
            if let Err(e) = seek(&mut f, start) {
                let _ = tx.blocking_send(Err(e));
                return;
            }
        }
        let mut remaining = content_len;
        while remaining > 0 {
            let want = (remaining as usize).min(DOWNLOAD_READ_BUF_BYTES);
            let mut chunk = Vec::with_capacity(want);
            match (&mut f).take(want as u64).read_to_end(&mut chunk) {
                Ok(0) => break,
                Ok(n) => {
                    remaining -= n as u64;
                    if tx.blocking_send(Ok(axum::body::Bytes::from(chunk))).is_err() {
                        break;
                    }
                }
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(e) => {
                    let _ = tx.blocking_send(Err(e));
                    break;
                }
            }
        }
    });
    let stream = futures_util::stream::unfold(rx, |mut rx| async move {
        rx.recv().await.map(|item| (item, rx))
    });

    builder.body(Body::from_stream(stream)).unwrap_or_else(|e| {
        ApiErr::internal(format!("response build failed: {e}")).into_response()
    })
}

#[derive(Debug, Deserialize)]
pub struct UploadInitBody {
    pub account: Option<String>,
    pub dir: String,
    pub name: String,
    pub size: u64,
    pub overwrite: Option<bool>,
}

#[derive(Debug, Deserialize)]
pub struct UploadPartQuery {
    pub id: String,
    pub offset: u64,
}

#[derive(Debug, Deserialize)]
pub struct UploadCompleteBody {
    pub id: String,
}

pub async fn upload(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<UploadQuery>,
    body: Body,
) -> ApiResult<Json<serde_json::Value>> {
    let user = state.require(&headers, "operator")?;
    let acct = resolve_account(q.account.as_deref())?;
    let dir = normalize_abs_path(&q.dir, &acct.home)?;
    let name = validate_entry_name(&q.name)?;
    if !dir.is_dir() {
        return Err(ApiErr::bad("destination directory does not exist"));
    }
    let limit = max_upload_bytes();
    let expected = parse_expected_size(&headers);
    if let Some(sz) = expected {
        if sz > limit {
            return Err(ApiErr("file exceeds maximum upload size".into(), 413));
        }
    }

    let overwrite = matches!(q.overwrite.as_deref(), Some("1") | Some("true") | Some("yes"));
    let final_path = if overwrite {
        dir.join(&name)
    } else {
        free_name(&dir, &name, false)
    };
    let final_name = final_path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or(name);
    let tmp_path = dir.join(format!(".dsd-upload-{}.part", uuid::Uuid::new_v4()));
    let fsync = upload_fsync_enabled();

    let file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp_path)
        .map_err(|e| io_err_to_api(e, &path_to_string(&dir)))?;
    if let Some(sz) = expected.filter(|&s| s > 0) {
        let _ = file.set_len(sz);
    }

    // Pipeline HTTP network receiving with a dedicated 4 MiB coalescing blocking disk writer.
    let (tx, mut rx) = tokio::sync::mpsc::channel::<axum::body::Bytes>(16);
    let tmp_for_writer = tmp_path.clone();
    let writer_handle = tokio::task::spawn_blocking(move || -> std::io::Result<u64> {
        let mut writer = std::io::BufWriter::with_capacity(UPLOAD_WRITE_BUF_BYTES, file);
        let mut total: u64 = 0;
        while let Some(chunk) = rx.blocking_recv() {
            writer.write_all(&chunk)?;
            total = total.saturating_add(chunk.len() as u64);
        }
        writer.flush()?;
        let inner = writer.into_inner().map_err(|e| e.into_error())?;
        if fsync {
            inner.sync_all()?;
        }
        drop(inner);
        Ok(total)
    });

    let mut stream = body.into_data_stream();
    let mut received: u64 = 0;
    let mut stream_err: Option<ApiErr> = None;

    while let Some(chunk_res) = stream.next().await {
        let chunk = match chunk_res {
            Ok(c) => c,
            Err(e) => {
                stream_err = Some(ApiErr::internal(format!("upload stream failed: {e}")));
                break;
            }
        };
        received = received.saturating_add(chunk.len() as u64);
        if received > limit {
            stream_err = Some(ApiErr("file exceeds maximum upload size".into(), 413));
            break;
        }
        if tx.send(chunk).await.is_err() {
            stream_err = Some(ApiErr::internal("upload writer closed unexpectedly".into()));
            break;
        }
    }
    drop(tx);

    let writer_res = writer_handle
        .await
        .map_err(|e| ApiErr::internal(format!("upload writer join failed: {e}")))?;

    if let Some(err) = stream_err {
        let _ = std::fs::remove_file(&tmp_for_writer);
        return Err(err);
    }
    let written = match writer_res {
        Ok(n) => n,
        Err(e) => {
            let _ = std::fs::remove_file(&tmp_for_writer);
            return Err(io_err_to_api(e, "upload write"));
        }
    };
    if let Some(sz) = expected {
        if sz != written {
            if let Ok(f) = std::fs::OpenOptions::new().write(true).open(&tmp_path) {
                let _ = f.set_len(written);
            }
        }
    }
    if let Err(e) = std::fs::rename(&tmp_path, &final_path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(io_err_to_api(e, "upload commit"));
    }
    maybe_chown_for_account(&final_path, &acct, &dir);
    let final_str = path_to_string(&final_path);
    state.db.audit(&actor_name(&user), "file-upload", &final_str);

    Ok(Json(serde_json::json!({
        "ok": true,
        "path": final_str,
        "name": final_name,
        "size": written,
    })))
}

/// Initialize a parallel sliced upload (pre-allocates a single temp file so parts
/// can be written lock-free at exact offsets via `pwrite` with zero concatenation).
pub async fn upload_init(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<UploadInitBody>,
) -> ApiResult<Json<serde_json::Value>> {
    let user = state.require(&headers, "operator")?;
    let owner = actor_name(&user);
    prune_stale_upload_sessions();
    {
        let map = upload_sessions()
            .lock()
            .map_err(|_| ApiErr::internal("upload session lock poisoned".into()))?;
        if map.len() >= MAX_CONCURRENT_UPLOAD_SESSIONS {
            return Err(ApiErr("too many concurrent uploads in progress".into(), 429));
        }
    }
    let acct = resolve_account(body.account.as_deref())?;
    let dir = normalize_abs_path(&body.dir, &acct.home)?;
    let name = validate_entry_name(&body.name)?;
    if !dir.is_dir() {
        return Err(ApiErr::bad("destination directory does not exist"));
    }
    let limit = max_upload_bytes();
    if body.size > limit {
        return Err(ApiErr("file exceeds maximum upload size".into(), 413));
    }
    let overwrite = body.overwrite.unwrap_or(false);
    let final_path = if overwrite {
        dir.join(&name)
    } else {
        free_name(&dir, &name, false)
    };
    let final_name = final_path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or(name);
    let id = uuid::Uuid::new_v4().to_string();
    let tmp_path = dir.join(format!(".dsd-upload-{id}.part"));

    let tmp_for_init = tmp_path.clone();
    let dir_str = path_to_string(&dir);
    let expected_size = body.size;
    let file = tokio::task::spawn_blocking(move || -> ApiResult<std::fs::File> {
        let f = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp_for_init)
            .map_err(|e| io_err_to_api(e, &dir_str))?;
        if expected_size > 0 {
            if let Err(e) = f.set_len(expected_size) {
                let _ = std::fs::remove_file(&tmp_for_init);
                return Err(io_err_to_api(e, "upload preallocate"));
            }
        }
        Ok(f)
    })
    .await
    .map_err(|e| ApiErr::internal(format!("upload init task failed: {e}")))??;

    let session = UploadSession {
        owner,
        dir,
        tmp_path,
        final_path,
        final_name: final_name.clone(),
        expected_size: body.size,
        account: acct,
        file: Arc::new(file),
        last_activity: Arc::new(AtomicI64::new(crate::models::now_ts())),
        active_parts: Arc::new(AtomicUsize::new(0)),
        received: Arc::new(Mutex::new(Vec::new())),
    };
    upload_sessions()
        .lock()
        .map_err(|_| ApiErr::internal("upload session lock poisoned".into()))?
        .insert(id.clone(), session);

    Ok(Json(serde_json::json!({
        "ok": true,
        "id": id,
        "name": final_name,
        "size": body.size,
    })))
}

/// Write one slice of a parallel upload directly at `offset` using positional `pwrite`.
pub async fn upload_part(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<UploadPartQuery>,
    body: Body,
) -> ApiResult<Json<serde_json::Value>> {
    let user = state.require(&headers, "operator")?;
    let actor = actor_name(&user);
    let (file, expected_size, last_activity, received_arc, _guard) = {
        let map = upload_sessions()
            .lock()
            .map_err(|_| ApiErr::internal("upload session lock poisoned".into()))?;
        let sess = map
            .get(&q.id)
            .ok_or_else(|| ApiErr::not_found("upload session not found or expired"))?;
        if sess.owner != actor {
            return Err(ApiErr::forbidden());
        }
        sess.active_parts.fetch_add(1, AtomicOrdering::AcqRel);
        sess.last_activity.store(crate::models::now_ts(), AtomicOrdering::Relaxed);
        let guard = ActivePartGuard {
            active_parts: sess.active_parts.clone(),
            last_activity: sess.last_activity.clone(),
        };
        (
            sess.file.clone(),
            sess.expected_size,
            sess.last_activity.clone(),
            sess.received.clone(),
            guard,
        )
    };
    if q.offset > expected_size {
        return Err(ApiErr::bad("offset exceeds declared upload size"));
    }

    // Coalesce incoming chunks into 4 MiB positional writes for maximum disk throughput.
    let (tx, mut rx) = tokio::sync::mpsc::channel::<axum::body::Bytes>(16);
    let mut base_offset = q.offset;
    let writer_last_activity = last_activity.clone();
    let writer_handle = tokio::task::spawn_blocking(move || -> std::io::Result<u64> {
        let mut buf: Vec<u8> = Vec::with_capacity(UPLOAD_WRITE_BUF_BYTES);
        let mut total: u64 = 0;
        while let Some(chunk) = rx.blocking_recv() {
            if buf.len() + chunk.len() > UPLOAD_WRITE_BUF_BYTES && !buf.is_empty() {
                file.write_all_at(&buf, base_offset)?;
                base_offset += buf.len() as u64;
                buf.clear();
                writer_last_activity.store(crate::models::now_ts(), AtomicOrdering::Relaxed);
            }
            if chunk.len() >= UPLOAD_WRITE_BUF_BYTES {
                if !buf.is_empty() {
                    file.write_all_at(&buf, base_offset)?;
                    base_offset += buf.len() as u64;
                    buf.clear();
                }
                file.write_all_at(&chunk, base_offset)?;
                base_offset += chunk.len() as u64;
                writer_last_activity.store(crate::models::now_ts(), AtomicOrdering::Relaxed);
            } else {
                buf.extend_from_slice(&chunk);
            }
            total = total.saturating_add(chunk.len() as u64);
        }
        if !buf.is_empty() {
            file.write_all_at(&buf, base_offset)?;
        }
        Ok(total)
    });

    let mut stream = body.into_data_stream();
    let mut received: u64 = 0;
    let mut stream_err: Option<ApiErr> = None;
    while let Some(chunk_res) = stream.next().await {
        let chunk = match chunk_res {
            Ok(c) => c,
            Err(e) => {
                stream_err = Some(ApiErr::internal(format!("part stream failed: {e}")));
                break;
            }
        };
        received = received.saturating_add(chunk.len() as u64);
        if q.offset.saturating_add(received) > expected_size {
            stream_err = Some(ApiErr::bad("part writes past declared upload size"));
            break;
        }
        if tx.send(chunk).await.is_err() {
            stream_err = Some(ApiErr::internal("part writer closed unexpectedly".into()));
            break;
        }
    }
    drop(tx);
    let written = writer_handle
        .await
        .map_err(|e| ApiErr::internal(format!("part writer join failed: {e}")))?
        .map_err(|e| io_err_to_api(e, "part write"))?;
    if let Some(err) = stream_err {
        return Err(err);
    }

    if written > 0 {
        let mut ranges = received_arc
            .lock()
            .map_err(|_| ApiErr::internal("upload range lock poisoned".into()))?;
        record_byte_range(&mut ranges, q.offset, q.offset.saturating_add(written))
            .map_err(ApiErr::bad)?;
    }

    Ok(Json(serde_json::json!({ "ok": true, "written": written })))
}

pub async fn upload_complete(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<UploadCompleteBody>,
) -> ApiResult<Json<serde_json::Value>> {
    let user = state.require(&headers, "operator")?;
    let actor = actor_name(&user);
    let sess = {
        let mut map = upload_sessions()
            .lock()
            .map_err(|_| ApiErr::internal("upload session lock poisoned".into()))?;
        let s = map
            .get(&body.id)
            .ok_or_else(|| ApiErr::not_found("upload session not found or expired"))?;
        if s.owner != actor {
            return Err(ApiErr::forbidden());
        }
        if s.active_parts.load(AtomicOrdering::Acquire) > 0 {
            return Err(ApiErr("upload parts still in progress".into(), 409));
        }
        let ranges = s
            .received
            .lock()
            .map_err(|_| ApiErr::internal("upload range lock poisoned".into()))?;
        if !ranges_cover_all(&ranges, s.expected_size) {
            return Err(ApiErr("upload incomplete: missing byte ranges".into(), 409));
        }
        drop(ranges);
        map.remove(&body.id)
            .ok_or_else(|| ApiErr::not_found("upload session not found or expired"))?
    };

    let final_path = sess.final_path.clone();
    let tmp_path = sess.tmp_path.clone();
    let dir = sess.dir.clone();
    let account = sess.account.clone();
    let file = sess.file;
    let fsync = upload_fsync_enabled();

    tokio::task::spawn_blocking(move || -> ApiResult<()> {
        if fsync {
            if let Err(e) = file.sync_all() {
                drop(file);
                let _ = std::fs::remove_file(&tmp_path);
                return Err(io_err_to_api(e, "upload fsync"));
            }
        }
        drop(file);
        if let Err(e) = std::fs::rename(&tmp_path, &final_path) {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(io_err_to_api(e, "upload commit"));
        }
        maybe_chown_for_account(&final_path, &account, &dir);
        Ok(())
    })
    .await
    .map_err(|e| ApiErr::internal(format!("upload commit task failed: {e}")))??;

    let final_str = path_to_string(&sess.final_path);
    state.db.audit(&actor, "file-upload", &final_str);

    Ok(Json(serde_json::json!({
        "ok": true,
        "path": final_str,
        "name": sess.final_name,
        "size": sess.expected_size,
    })))
}

pub async fn upload_abort(
    State(state): State<AppState>,
    headers: HeaderMap,
    AxumPath(id): AxumPath<String>,
) -> ApiResult<Json<serde_json::Value>> {
    let user = state.require(&headers, "operator")?;
    let actor = actor_name(&user);
    if let Ok(mut map) = upload_sessions().lock() {
        if let Some(s) = map.get(&id) {
            if s.owner != actor {
                return Err(ApiErr::forbidden());
            }
        }
        if let Some(sess) = map.remove(&id) {
            let _ = std::fs::remove_file(&sess.tmp_path);
        }
    }
    Ok(Json(serde_json::json!({ "ok": true })))
}

pub async fn mkdir(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<MkdirBody>,
) -> ApiResult<Json<serde_json::Value>> {
    let user = state.require(&headers, "operator")?;
    let acct = resolve_account(body.account.as_deref())?;
    let parent = normalize_abs_path(&body.path, &acct.home)?;
    let name = validate_entry_name(&body.name)?;
    let target = parent.join(&name);
    if std::fs::symlink_metadata(&target).is_ok() {
        return Err(ApiErr("an item with that name already exists".into(), 409));
    }
    std::fs::create_dir(&target).map_err(|e| io_err_to_api(e, &path_to_string(&target)))?;
    maybe_chown_for_account(&target, &acct, &parent);
    let p_str = path_to_string(&target);
    state.db.audit(&actor_name(&user), "file-mkdir", &p_str);
    Ok(Json(serde_json::json!({ "ok": true, "path": p_str })))
}

pub async fn rename(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<RenameBody>,
) -> ApiResult<Json<serde_json::Value>> {
    let user = state.require(&headers, "operator")?;
    let acct = resolve_account(body.account.as_deref())?;
    let src = normalize_abs_path(&body.path, &acct.home)?;
    let src_str = path_to_string(&src);
    if src_str == "/" {
        return Err(ApiErr::bad("cannot rename /"));
    }
    let new_name = validate_entry_name(&body.new_name)?;
    let parent = src.parent().ok_or_else(|| ApiErr::bad("no parent directory"))?;
    let dst = parent.join(&new_name);
    if src == dst {
        return Ok(Json(serde_json::json!({ "ok": true, "path": src_str })));
    }
    if std::fs::symlink_metadata(&dst).is_ok() {
        return Err(ApiErr("an item with that name already exists".into(), 409));
    }
    std::fs::rename(&src, &dst).map_err(|e| io_err_to_api(e, &src_str))?;
    let dst_str = path_to_string(&dst);
    state.db.audit(&actor_name(&user), "file-rename", &format!("{src_str} -> {dst_str}"));
    Ok(Json(serde_json::json!({ "ok": true, "path": dst_str })))
}

pub async fn move_items(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<MoveCopyBody>,
) -> ApiResult<Json<serde_json::Value>> {
    let user = state.require(&headers, "operator")?;
    let acct = resolve_account(body.account.as_deref())?;
    let dest_dir = normalize_abs_path(&body.destination, &acct.home)?;
    if !dest_dir.is_dir() {
        return Err(ApiErr::bad("destination directory does not exist"));
    }
    if body.paths.is_empty() {
        return Err(ApiErr::bad("no paths provided"));
    }
    let mut moved = 0usize;
    for raw in &body.paths {
        let src = normalize_abs_path(raw, &acct.home)?;
        let src_str = path_to_string(&src);
        if PROTECTED_DELETE_PATHS.contains(&src_str.as_str()) {
            return Err(ApiErr::bad(&format!("refusing to move protected path '{src_str}'")));
        }
        let name = src
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .ok_or_else(|| ApiErr::bad("invalid source path"))?;
        let is_dir = std::fs::symlink_metadata(&src)
            .map_err(|e| io_err_to_api(e, &src_str))?
            .is_dir();
        let target = if src.parent() == Some(dest_dir.as_path()) {
            src.clone()
        } else {
            free_name(&dest_dir, &name, is_dir)
        };
        if target != src {
            move_path(&src, &target).map_err(|e| io_err_to_api(e, &src_str))?;
            maybe_chown_for_account(&target, &acct, &dest_dir);
            let dst_str = path_to_string(&target);
            state.db.audit(&actor_name(&user), "file-move", &format!("{src_str} -> {dst_str}"));
            moved += 1;
        }
    }
    Ok(Json(serde_json::json!({ "ok": true, "moved": moved })))
}

pub async fn copy_items(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<MoveCopyBody>,
) -> ApiResult<Json<serde_json::Value>> {
    let user = state.require(&headers, "operator")?;
    let acct = resolve_account(body.account.as_deref())?;
    let dest_dir = normalize_abs_path(&body.destination, &acct.home)?;
    if !dest_dir.is_dir() {
        return Err(ApiErr::bad("destination directory does not exist"));
    }
    if body.paths.is_empty() {
        return Err(ApiErr::bad("no paths provided"));
    }
    let mut copied = 0usize;
    for raw in &body.paths {
        let src = normalize_abs_path(raw, &acct.home)?;
        let src_str = path_to_string(&src);
        let name = src
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .ok_or_else(|| ApiErr::bad("invalid source path"))?;
        let is_dir = std::fs::symlink_metadata(&src)
            .map_err(|e| io_err_to_api(e, &src_str))?
            .is_dir();
        let target = free_name(&dest_dir, &name, is_dir);
        copy_recursive(&src, &target).map_err(|e| io_err_to_api(e, &src_str))?;
        maybe_chown_for_account(&target, &acct, &dest_dir);
        state.db.audit(
            &actor_name(&user),
            "file-copy",
            &format!("{src_str} -> {}", path_to_string(&target)),
        );
        copied += 1;
    }
    Ok(Json(serde_json::json!({ "ok": true, "copied": copied })))
}

pub async fn delete_items(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<DeleteBody>,
) -> ApiResult<Json<serde_json::Value>> {
    let user = state.require(&headers, "operator")?;
    let acct = resolve_account(body.account.as_deref())?;
    if body.paths.is_empty() {
        return Err(ApiErr::bad("no paths provided"));
    }
    let mut deleted = 0usize;
    for raw in &body.paths {
        let target = normalize_abs_path(raw, &acct.home)?;
        let target_str = path_to_string(&target);
        if PROTECTED_DELETE_PATHS.contains(&target_str.as_str()) {
            return Err(ApiErr::bad(&format!("refusing to delete protected system path '{target_str}'")));
        }
        let lmd = std::fs::symlink_metadata(&target).map_err(|e| io_err_to_api(e, &target_str))?;
        if lmd.file_type().is_dir() && !lmd.file_type().is_symlink() {
            std::fs::remove_dir_all(&target).map_err(|e| io_err_to_api(e, &target_str))?;
        } else {
            std::fs::remove_file(&target).map_err(|e| io_err_to_api(e, &target_str))?;
        }
        state.db.audit(&actor_name(&user), "file-delete", &target_str);
        deleted += 1;
    }
    Ok(Json(serde_json::json!({ "ok": true, "deleted": deleted })))
}

pub async fn get_state(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> ApiResult<Json<serde_json::Value>> {
    let user = state.require(&headers, "operator")?;
    let key = state_setting_key(&user);
    let parsed = state
        .db
        .setting_get(&key)
        .and_then(|s| serde_json::from_str::<serde_json::Value>(&s).ok());
    Ok(Json(serde_json::json!({ "state": parsed })))
}

pub async fn put_state(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<StateBody>,
) -> ApiResult<Json<serde_json::Value>> {
    let user = state.require(&headers, "operator")?;
    let serialized = serde_json::to_string(&body.state)
        .map_err(|e| ApiErr::bad(&format!("invalid state JSON: {e}")))?;
    if serialized.len() > MAX_STATE_BYTES {
        return Err(ApiErr::bad("file manager state payload too large"));
    }
    let key = state_setting_key(&user);
    state.db.setting_set(&key, &serialized);
    Ok(Json(serde_json::json!({ "ok": true })))
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn natural_sort_handles_numbers_and_case() {
        let mut names = vec!["file10.txt", "File2.txt", "file1.txt", "file01.txt", "alpha", "Beta"];
        names.sort_by(|a, b| natural_cmp(a, b));
        assert_eq!(names, vec!["alpha", "Beta", "file1.txt", "file01.txt", "File2.txt", "file10.txt"]);
    }

    #[test]
    fn normalize_path_collapses_traversal() {
        assert_eq!(path_to_string(&normalize_abs_path("/home/a/../b/./c", "/root").unwrap()), "/home/b/c");
        assert_eq!(path_to_string(&normalize_abs_path("~/docs", "/home/alice").unwrap()), "/home/alice/docs");
        assert_eq!(path_to_string(&normalize_abs_path("/../../../etc", "/root").unwrap()), "/etc");
        assert!(normalize_abs_path("/tmp/a\0b", "/root").is_err());
    }

    #[test]
    fn validate_entry_name_rejects_bad_names() {
        assert!(validate_entry_name("").is_err());
        assert!(validate_entry_name(".").is_err());
        assert!(validate_entry_name("..").is_err());
        assert!(validate_entry_name("a/b").is_err());
        assert!(validate_entry_name("a\\b").is_err());
        assert!(validate_entry_name("a\0b").is_err());
        assert_eq!(validate_entry_name("hello world.png").unwrap(), "hello world.png");
    }

    #[test]
    fn text_sniffer_detects_utf8_utf16_and_binary() {
        assert_eq!(sniff_and_decode_text(b"hello\nworld"), Some(("hello\nworld".into(), "UTF-8")));
        assert_eq!(sniff_and_decode_text(b"\xef\xbb\xbfhi"), Some(("hi".into(), "UTF-8 BOM")));
        assert_eq!(sniff_and_decode_text(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"), None);
        let trunc = b"abc\xe2\x82";
        assert_eq!(sniff_and_decode_text(trunc), Some(("abc".into(), "UTF-8")));
    }

    #[test]
    fn free_name_avoids_collisions() {
        let dir = std::env::temp_dir().join(format!("dsd-free-name-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("photo.png"), b"1").unwrap();
        std::fs::write(dir.join("photo (2).png"), b"2").unwrap();
        let next = free_name(&dir, "photo.png", false);
        assert_eq!(next.file_name().unwrap().to_string_lossy(), "photo (3).png");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn dir_size_bounded_computes_nested_size() {
        let dir = std::env::temp_dir().join(format!("dsd-dir-size-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::write(dir.join("a.bin"), vec![0u8; 512]).unwrap();
        std::fs::write(dir.join("sub/b.bin"), vec![0u8; 1024]).unwrap();
        let (bytes, partial) = dir_size_bounded(&dir);
        assert_eq!(bytes, 1536);
        assert!(!partial);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sort_entries_keeps_dirs_first_and_sorts_by_size() {
        let mk = |name: &str, kind: &str, size: u64| FileEntry {
            name: name.into(),
            path: format!("/tmp/{name}"),
            kind: kind.into(),
            size,
            size_partial: false,
            modified_ms: 0,
            mode: 0o644,
            perms: String::new(),
            owner: String::new(),
            group: String::new(),
            is_hidden: false,
            is_symlink: false,
            symlink_target: None,
            ext: String::new(),
            mime: String::new(),
            is_image: false,
            is_text: false,
        };
        let mut items = vec![
            mk("big_file", "file", 5000),
            mk("small_dir", "dir", 100),
            mk("big_dir", "dir", 900),
            mk("tiny_file", "file", 10),
        ];
        sort_entries(&mut items, "size", "desc");
        let order: Vec<&str> = items.iter().map(|i| i.name.as_str()).collect();
        assert_eq!(order, vec!["big_dir", "small_dir", "big_file", "tiny_file"]);
    }

    #[test]
    fn byte_range_tracking_handles_out_of_order_retries_and_50gb_offsets() {
        let fifty_gb: u64 = 50 * 1024 * 1024 * 1024;
        let slice: u64 = 64 * 1024 * 1024;
        let mut ranges = Vec::new();
        // Out-of-order + overlapping retry
        record_byte_range(&mut ranges, slice, slice * 2).unwrap();
        record_byte_range(&mut ranges, 0, slice).unwrap();
        record_byte_range(&mut ranges, slice / 2, slice * 2).unwrap();
        assert_eq!(ranges, vec![(0, slice * 2)]);
        assert!(!ranges_cover_all(&ranges, fifty_gb));
        // Fill remaining tail
        record_byte_range(&mut ranges, slice * 2, fifty_gb).unwrap();
        assert_eq!(ranges, vec![(0, fifty_gb)]);
        assert!(ranges_cover_all(&ranges, fifty_gb));
        // Large 50 GiB HTTP Range header check
        assert_eq!(
            parse_range_header(&format!("bytes={}-{}", fifty_gb - 1024, fifty_gb - 1), fifty_gb),
            Some((fifty_gb - 1024, fifty_gb - 1))
        );
        assert!(ranges_cover_all(&[], 0));
    }
}
