//! Persistent per-account file manager backend for DSD.
//!
//! Core algorithms adapted in design from `gelenmedya/rustyfiles` (MIT):
//! - Natural alphanumeric sorting with folders-first and uncolored-last semantics (`rf-core/src/sort.rs`)
//! - BOM/UTF-8/binary sniffing and boundary-safe text preview loading (`rf-core/src/textload.rs`)
//! - Atomic temp-file + rename writes, `name (2).ext` collision avoidance, and
//!   cross-device copy+remove moves (`rf-linux/src/ops.rs`)
//! - Persistent color tags stored in DSD's SQLite `file_colors` table (`rf-core/src/tags.rs`)

use crate::auth::{self, ApiErr, ApiResult};
use crate::collectors::users;
use crate::state::AppState;
use crate::util;
use axum::{
    body::Body,
    extract::{Query, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::collections::HashMap;
use std::io::Read;
use std::os::unix::fs::{FileTypeExt, MetadataExt, PermissionsExt};
use std::path::{Component, Path, PathBuf};
use tokio::io::AsyncWriteExt;

const DEFAULT_MAX_UPLOAD_BYTES: u64 = 2 * 1024 * 1024 * 1024; // 2 GiB
const PREVIEW_MAX_BYTES: usize = 256 * 1024; // 256 KiB
const MAX_STATE_BYTES: usize = 128 * 1024;
const VALID_COLORS: &[&str] = &["red", "orange", "amber", "green", "blue", "violet", "gray"];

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
    pub color: Option<String>,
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
}

#[derive(Debug, Clone, Serialize)]
pub struct FilePreviewResponse {
    pub path: String,
    pub name: String,
    pub kind: String, // "image" | "text" | "binary" | "dir" | "other"
    pub size: u64,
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
    pub color: Option<String>,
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
pub struct ColorBody {
    pub path: String,
    pub color: Option<String>,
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

fn resolve_account(requested: Option<&str>) -> ApiResult<FileAccount> {
    let (default_name, accounts) = build_accounts();
    let target = requested
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(default_name.as_str());
    if let Some(found) = accounts.into_iter().find(|a| a.username == target) {
        return Ok(found);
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

fn validate_color(raw: Option<&str>) -> ApiResult<Option<String>> {
    match raw.map(str::trim).filter(|s| !s.is_empty()) {
        None | Some("none") => Ok(None),
        Some(c) => {
            let lower = c.to_ascii_lowercase();
            if VALID_COLORS.contains(&lower.as_str()) {
                Ok(Some(lower))
            } else {
                Err(ApiErr::bad(&format!(
                    "invalid color '{c}' (expected one of: {})",
                    VALID_COLORS.join(", ")
                )))
            }
        }
    }
}

fn color_rank(c: Option<&str>) -> u8 {
    match c {
        Some("red") => 0,
        Some("orange") => 1,
        Some("amber") => 2,
        Some("green") => 3,
        Some("blue") => 4,
        Some("violet") => 5,
        Some("gray") => 6,
        _ => u8::MAX,
    }
}

fn format_perms(mode: u32, is_dir: bool, is_symlink: bool) -> String {
    let first = if is_symlink {
        'l'
    } else if is_dir {
        'd'
    } else {
        '-'
    };
    let mut s = String::with_capacity(10);
    s.push(first);
    let bits = [
        (0o400, 'r'), (0o200, 'w'), (0o100, 'x'),
        (0o040, 'r'), (0o020, 'w'), (0o010, 'x'),
        (0o004, 'r'), (0o002, 'w'), (0o001, 'x'),
    ];
    for (mask, ch) in bits {
        s.push(if mode & mask != 0 { ch } else { '-' });
    }
    s
}

fn id_maps() -> (HashMap<u32, String>, HashMap<u32, String>) {
    let mut uids = HashMap::new();
    for e in util::parse_passwd() {
        uids.insert(e.uid, e.username);
    }
    let mut gids = HashMap::new();
    if let Ok(content) = std::fs::read_to_string("/etc/group") {
        for line in content.lines() {
            let p: Vec<&str> = line.split(':').collect();
            if p.len() >= 3 {
                if let Ok(gid) = p[2].parse::<u32>() {
                    gids.insert(gid, p[0].to_string());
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
        // Uncolored items stay last in both directions for `color` sort.
        if key == "color" {
            let ar = color_rank(a.color.as_deref());
            let br = color_rank(b.color.as_deref());
            match (ar == u8::MAX, br == u8::MAX) {
                (true, false) => return Ordering::Greater,
                (false, true) => return Ordering::Less,
                (true, true) => return natural_cmp(&a.name, &b.name),
                _ => {
                    let ord = ar.cmp(&br);
                    let ord = if desc { ord.reverse() } else { ord };
                    return ord.then_with(|| natural_cmp(&a.name, &b.name));
                }
            }
        }
        let primary = match key {
            "modified" => a.modified_ms.cmp(&b.modified_ms),
            "size" => a.size.cmp(&b.size),
            "type" => a.ext.cmp(&b.ext),
            _ => Ordering::Equal,
        };
        let ord = if matches!(key, "modified" | "size" | "type") {
            let d = if desc { primary.reverse() } else { primary };
            d.then_with(|| natural_cmp(&a.name, &b.name))
        } else {
            let d = natural_cmp(&a.name, &b.name);
            if desc { d.reverse() } else { d }
        };
        ord
    });
}

/// Sniff encoding and decode a preview byte buffer safely, adapted from
/// `rustyfiles/crates/rf-core/src/textload.rs`. Returns `None` if binary.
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
    colors: &HashMap<String, String>,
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
        std::fs::metadata(full_path).unwrap_or_else(|_| lmd.clone())
    } else {
        lmd.clone()
    };
    let ft = effective_md.file_type();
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
    Some(FileEntry {
        name: name.to_string(),
        color: colors.get(&path_str).cloned(),
        path: path_str,
        kind: kind.into(),
        size: if is_dir { 0 } else { effective_md.len() },
        modified_ms: modified_ms_of(&effective_md),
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
    let colors = state.db.get_file_colors_in_dir(&current_path);
    let (uids, gids) = id_maps();

    let rd = std::fs::read_dir(&target).map_err(|e| io_err_to_api(e, &current_path))?;
    let mut all_entries: Vec<FileEntry> = Vec::new();
    for item in rd.flatten() {
        let name = item.file_name().to_string_lossy().into_owned();
        if let Some(entry) = build_entry(&item.path(), &name, &colors, &uids, &gids) {
            all_entries.push(entry);
        }
    }

    let total_count = all_entries.len();
    let mut entries: Vec<FileEntry> = all_entries
        .into_iter()
        .filter(|e| show_hidden || !e.is_hidden)
        .filter(|e| filter_q.is_empty() || e.name.to_ascii_lowercase().contains(&filter_q))
        .collect();
    sort_entries(&mut entries, sort_key, sort_dir);
    let filtered_count = entries.len();
    let roots = build_roots(&acct, &state.config);

    Ok(Json(FileListResponse {
        account: acct.username,
        current_path,
        parent_path,
        home: acct.home,
        roots,
        entries,
        total_count,
        filtered_count,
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
    let (uids, gids) = id_maps();
    let owner = uids.get(&lmd.uid()).cloned().unwrap_or_else(|| lmd.uid().to_string());
    let group = gids.get(&lmd.gid()).cloned().unwrap_or_else(|| lmd.gid().to_string());
    let is_dir = md.is_dir();
    let perms = format_perms(lmd.mode(), is_dir, lmd.file_type().is_symlink());
    let ext = ext_of(&name, is_dir);
    let mime = if is_dir { "inode/directory" } else { mime_for_ext(&ext) };
    let color = state.db.get_file_color(&path_str);
    let enc_acct = url_encode_component(&acct.username);
    let enc_path = url_encode_component(&path_str);
    let raw_url = format!("/api/files/raw?account={enc_acct}&path={enc_path}");
    let download_url = format!("{raw_url}&download=1");

    if is_dir {
        return Ok(Json(FilePreviewResponse {
            path: path_str,
            name,
            kind: "dir".into(),
            size: 0,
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
            color,
        }));
    }

    if is_image_ext(&ext) {
        return Ok(Json(FilePreviewResponse {
            path: path_str,
            name,
            kind: "image".into(),
            size: md.len(),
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
            color,
        }));
    }

    if !md.is_file() {
        return Ok(Json(FilePreviewResponse {
            path: path_str,
            name,
            kind: "other".into(),
            size: md.len(),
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
            color,
        }));
    }

    let mut f = std::fs::File::open(&target).map_err(|e| io_err_to_api(e, &path_str))?;
    let to_read = (md.len() as usize).min(PREVIEW_MAX_BYTES + 1);
    let mut buf = vec![0u8; to_read];
    let n = f.read(&mut buf).map_err(|e| io_err_to_api(e, &path_str))?;
    buf.truncate(n);
    let truncated = md.len() as usize > PREVIEW_MAX_BYTES || n > PREVIEW_MAX_BYTES;
    if buf.len() > PREVIEW_MAX_BYTES {
        buf.truncate(PREVIEW_MAX_BYTES);
    }

    match sniff_and_decode_text(&buf) {
        Some((content, encoding)) => Ok(Json(FilePreviewResponse {
            path: path_str,
            name,
            kind: "text".into(),
            size: md.len(),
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
            color,
        })),
        None => Ok(Json(FilePreviewResponse {
            path: path_str,
            name,
            kind: "binary".into(),
            size: md.len(),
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
            color,
        })),
    }
}

pub async fn raw(
    State(state): State<AppState>,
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
    let ext = ext_of(&name, false);
    let mime = mime_for_ext(&ext);
    let force_download = matches!(q.download.as_deref(), Some("1") | Some("true") | Some("yes"));

    let file = match tokio::fs::File::open(&target).await {
        Ok(f) => f,
        Err(e) => return io_err_to_api(e, &path_str).into_response(),
    };
    // Stream file in 64 KiB chunks so large downloads never balloon RAM.
    let stream = futures_util::stream::try_unfold(file, |mut f| async move {
        use tokio::io::AsyncReadExt;
        let mut buf = vec![0u8; 64 * 1024];
        let n = f.read(&mut buf).await?;
        if n == 0 {
            return Ok::<_, std::io::Error>(None);
        }
        buf.truncate(n);
        Ok(Some((axum::body::Bytes::from(buf), f)))
    });

    let safe_name = sanitize_header_filename(&name);
    let mut builder = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_LENGTH, md.len())
        .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
        .header(header::CACHE_CONTROL, "private, max-age=60");

    if force_download {
        builder = builder.header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{safe_name}\""),
        );
    } else if mime == "image/svg+xml" {
        // Allow SVG preview safely in <img> with sandbox CSP to block scripts.
        builder = builder
            .header(header::CONTENT_SECURITY_POLICY, "default-src 'none'; style-src 'unsafe-inline'; sandbox")
            .header(header::CONTENT_DISPOSITION, format!("inline; filename=\"{safe_name}\""));
    } else if is_safe_inline_image(mime) {
        builder = builder.header(
            header::CONTENT_DISPOSITION,
            format!("inline; filename=\"{safe_name}\""),
        );
    } else {
        // Active content types (html, js, xml, etc.) always download as attachment.
        builder = builder.header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{safe_name}\""),
        );
    }

    builder.body(Body::from_stream(stream)).unwrap_or_else(|e| {
        ApiErr::internal(format!("response build failed: {e}")).into_response()
    })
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
    let limit = max_upload_bytes();

    let mut file = tokio::fs::File::create(&tmp_path)
        .await
        .map_err(|e| io_err_to_api(e, &path_to_string(&dir)))?;
    let mut stream = body.into_data_stream();
    let mut written: u64 = 0;

    while let Some(chunk_res) = stream.next().await {
        let chunk = match chunk_res {
            Ok(c) => c,
            Err(e) => {
                drop(file);
                let _ = tokio::fs::remove_file(&tmp_path).await;
                return Err(ApiErr::internal(format!("upload stream failed: {e}")));
            }
        };
        written = written.saturating_add(chunk.len() as u64);
        if written > limit {
            drop(file);
            let _ = tokio::fs::remove_file(&tmp_path).await;
            return Err(ApiErr("file exceeds maximum upload size".into(), 413));
        }
        if let Err(e) = file.write_all(&chunk).await {
            drop(file);
            let _ = tokio::fs::remove_file(&tmp_path).await;
            return Err(io_err_to_api(e, "upload write"));
        }
    }

    if let Err(e) = file.flush().await {
        drop(file);
        let _ = tokio::fs::remove_file(&tmp_path).await;
        return Err(io_err_to_api(e, "upload flush"));
    }
    let _ = file.sync_all().await;
    drop(file);

    if let Err(e) = tokio::fs::rename(&tmp_path, &final_path).await {
        let _ = tokio::fs::remove_file(&tmp_path).await;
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
    state.db.move_file_colors(&src_str, &dst_str);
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
            state.db.move_file_colors(&src_str, &dst_str);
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
        state.db.delete_file_colors(&target_str);
        state.db.audit(&actor_name(&user), "file-delete", &target_str);
        deleted += 1;
    }
    Ok(Json(serde_json::json!({ "ok": true, "deleted": deleted })))
}

pub async fn set_color(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(body): Json<ColorBody>,
) -> ApiResult<Json<serde_json::Value>> {
    let user = state.require(&headers, "operator")?;
    let acct = resolve_account(None)?;
    let target = normalize_abs_path(&body.path, &acct.home)?;
    let path_str = path_to_string(&target);
    let color = validate_color(body.color.as_deref())?;
    state
        .db
        .set_file_color(&path_str, color.as_deref())
        .map_err(|e| ApiErr::internal(e.to_string()))?;
    state.db.audit(
        &actor_name(&user),
        "file-color",
        &format!("{path_str}={}", color.as_deref().unwrap_or("none")),
    );
    Ok(Json(serde_json::json!({
        "ok": true,
        "path": path_str,
        "color": color,
    })))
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
    fn validate_color_palette() {
        assert_eq!(validate_color(None).unwrap(), None);
        assert_eq!(validate_color(Some("none")).unwrap(), None);
        assert_eq!(validate_color(Some("BLUE")).unwrap(), Some("blue".into()));
        assert!(validate_color(Some("magenta")).is_err());
    }

    #[test]
    fn text_sniffer_detects_utf8_utf16_and_binary() {
        assert_eq!(sniff_and_decode_text(b"hello\nworld"), Some(("hello\nworld".into(), "UTF-8")));
        assert_eq!(sniff_and_decode_text(b"\xef\xbb\xbfhi"), Some(("hi".into(), "UTF-8 BOM")));
        assert_eq!(sniff_and_decode_text(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"), None);
        // Truncated 3-byte UTF-8 sequence stays valid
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
    fn sort_entries_keeps_dirs_first_and_uncolored_last() {
        let mk = |name: &str, kind: &str, color: Option<&str>| FileEntry {
            name: name.into(),
            path: format!("/tmp/{name}"),
            kind: kind.into(),
            size: 0,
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
            color: color.map(Into::into),
        };
        let mut items = vec![
            mk("zfile", "file", None),
            mk("plain_dir", "dir", None),
            mk("blue_dir", "dir", Some("blue")),
            mk("red_dir", "dir", Some("red")),
        ];
        sort_entries(&mut items, "color", "asc");
        let order: Vec<&str> = items.iter().map(|i| i.name.as_str()).collect();
        assert_eq!(order, vec!["red_dir", "blue_dir", "plain_dir", "zfile"]);
        sort_entries(&mut items, "color", "desc");
        let order_desc: Vec<&str> = items.iter().map(|i| i.name.as_str()).collect();
        assert_eq!(order_desc, vec!["blue_dir", "red_dir", "plain_dir", "zfile"]);
    }
}
