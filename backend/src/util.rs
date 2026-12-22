use std::collections::HashMap;
use std::process::Stdio;
use tokio::process::Command;

pub fn which(bin: &str) -> Option<String> {
    if bin.contains('/') {
        return if std::path::Path::new(bin).exists() { Some(bin.into()) } else { None };
    }
    let path = std::env::var("PATH").unwrap_or_default();
    for dir in path.split(':') {
        if dir.is_empty() { continue; }
        let cand = std::path::Path::new(dir).join(bin);
        if cand.exists() { return Some(cand.to_string_lossy().into()); }
    }
    for dir in ["/usr/bin", "/usr/local/bin", "/bin", "/sbin"] {
        let cand = std::path::Path::new(dir).join(bin);
        if cand.exists() { return Some(cand.to_string_lossy().into()); }
    }
    None
}

pub fn current_uid() -> u32 {
    if let Ok(s) = std::fs::read_to_string("/proc/self/status") {
        for line in s.lines() {
            if let Some(rest) = line.strip_prefix("Uid:") {
                if let Some(first) = rest.split_whitespace().next() {
                    return first.parse().unwrap_or(1000);
                }
            }
        }
    }
    1000
}
pub fn is_root() -> bool { current_uid() == 0 }

/// Build a tokio Command, prefixed with `sudo -n` if not privileged.
pub fn maybe_sudo(program: &str, args: &[&str]) -> Command {
    if !is_root() {
        if let Some(sudo) = which("sudo") {
            let mut c = Command::new(sudo);
            c.arg("-n").arg(program).args(args);
            return c;
        }
    }
    let mut c = Command::new(program);
    c.args(args);
    c
}

pub async fn run_capture(cmd: &mut Command, timeout_secs: u64) -> (String, String, bool) {
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let fut = async {
        match cmd.output().await {
            Ok(o) => (
                String::from_utf8_lossy(&o.stdout).into_owned(),
                String::from_utf8_lossy(&o.stderr).into_owned(),
                o.status.success(),
            ),
            Err(e) => (String::new(), e.to_string(), false),
        }
    };
    match tokio::time::timeout(std::time::Duration::from_secs(timeout_secs.max(1)), fut).await {
        Ok(v) => v,
        Err(_) => (String::new(), "command timed out".into(), false),
    }
}

pub async fn run_program(program: &str, args: &[&str], timeout_secs: u64) -> (String, String, bool) {
    let mut c = Command::new(program);
    c.args(args);
    run_capture(&mut c, timeout_secs).await
}

#[derive(Debug, Clone)]
pub struct PasswdEntry {
    pub username: String,
    pub uid: u32,
    pub gid: u32,
    pub home: String,
    pub shell: String,
}

pub fn parse_passwd() -> Vec<PasswdEntry> {
    let mut out = Vec::new();
    if let Ok(content) = std::fs::read_to_string("/etc/passwd") {
        for line in content.lines() {
            let parts: Vec<&str> = line.split(':').collect();
            if parts.len() >= 7 {
                if let (Ok(uid), Ok(gid)) = (parts[2].parse::<u32>(), parts[3].parse::<u32>()) {
                    out.push(PasswdEntry { username: parts[0].into(), uid, gid, home: parts[5].into(), shell: parts[6].into() });
                }
            }
        }
    }
    out
}

pub fn parse_group_full() -> (HashMap<u32, String>, HashMap<String, Vec<String>>) {
    let mut map: HashMap<String, Vec<String>> = HashMap::new();
    let mut gid_name: HashMap<u32, String> = HashMap::new();
    if let Ok(content) = std::fs::read_to_string("/etc/group") {
        for line in content.lines() {
            let mut it = line.split(':');
            let Some(name) = it.next() else { continue };
            let _pw = it.next();
            let Some(gid_s) = it.next() else { continue };
            let Some(members_s) = it.next() else { continue };
            if let Ok(gid) = gid_s.parse::<u32>() {
                gid_name.insert(gid, name.to_string());
            }
            let members: Vec<String> = if members_s.is_empty() {
                Vec::new()
            } else {
                members_s.split(',').map(|s| s.to_string()).collect()
            };
            map.insert(name.to_string(), members);
        }
    }
    (gid_name, map)
}

#[allow(dead_code)]
pub fn parse_group() -> HashMap<String, Vec<String>> {
    parse_group_full().1
}

/// Fast single-pass lookup for one UID and one GID name without allocating full HashMaps.
pub fn lookup_uid_gid_names(uid: u32, gid: u32) -> (Option<String>, Option<String>) {
    let mut uname = None;
    if let Ok(content) = std::fs::read_to_string("/etc/passwd") {
        for line in content.lines() {
            let mut it = line.split(':');
            let Some(name) = it.next() else { continue };
            let _pw = it.next();
            if it.next().and_then(|s| s.parse::<u32>().ok()) == Some(uid) {
                uname = Some(name.to_string());
                break;
            }
        }
    }
    let gname = primary_group_name(gid);
    (uname, gname)
}

pub fn primary_group_name(gid: u32) -> Option<String> {
    if let Ok(content) = std::fs::read_to_string("/etc/group") {
        for line in content.lines() {
            let mut it = line.split(':');
            let Some(name) = it.next() else { continue };
            let _pw = it.next();
            if it.next().and_then(|s| s.parse::<u32>().ok()) == Some(gid) {
                return Some(name.to_string());
            }
        }
    }
    None
}

pub fn uid_for_user(username: &str) -> Option<u32> {
    parse_passwd().into_iter().find(|e| e.username == username).map(|e| e.uid)
}
pub fn uid_gid_for_user(username: &str) -> Option<(u32, u32)> {
    parse_passwd().into_iter().find(|e| e.username == username).map(|e| (e.uid, e.gid))
}
#[allow(dead_code)]
pub fn home_for_user(username: &str) -> Option<String> {
    parse_passwd().into_iter().find(|e| e.username == username).map(|e| e.home)
}

/// Returns true when the Linux host has SELinux in enforcing mode.
/// Honors `DSD_SELINUX_ENFORCING=1|0` for deterministic tests.
pub fn selinux_enforcing() -> bool {
    if let Ok(v) = std::env::var("DSD_SELINUX_ENFORCING") {
        let t = v.trim();
        if t == "1" || t.eq_ignore_ascii_case("true") {
            return true;
        }
        if t == "0" || t.eq_ignore_ascii_case("false") {
            return false;
        }
    }
    std::fs::read_to_string("/sys/fs/selinux/enforce")
        .map(|s| s.trim() == "1")
        .unwrap_or(false)
}

/// Inspect `/proc/net/{tcp,tcp6,udp,udp6}` for currently bound local ports so
/// deploy wizards can detect conflicts with non-container host services too.
pub fn host_listening_ports() -> Vec<(u16, String)> {
    let mut seen: std::collections::BTreeSet<(u16, String)> = std::collections::BTreeSet::new();
    let files = [
        ("/proc/net/tcp", "tcp", "0A"),
        ("/proc/net/tcp6", "tcp", "0A"),
        ("/proc/net/udp", "udp", "07"),
        ("/proc/net/udp6", "udp", "07"),
    ];
    for (path, proto, want_state) in files {
        let Ok(content) = std::fs::read_to_string(path) else { continue };
        for line in content.lines().skip(1) {
            let mut cols = line.split_whitespace();
            let _sl = cols.next();
            let Some(local_addr) = cols.next() else { continue };
            let _rem = cols.next();
            let Some(state) = cols.next() else { continue };
            if !state.eq_ignore_ascii_case(want_state) {
                continue;
            }
            if let Some((_, port_hex)) = local_addr.rsplit_once(':') {
                if let Ok(port) = u16::from_str_radix(port_hex, 16) {
                    if port > 0 {
                        seen.insert((port, proto.to_string()));
                    }
                }
            }
        }
    }
    seen.into_iter().collect()
}

/// Run a program with root privileges. As root: direct. Otherwise `sudo`,
/// feeding the password on stdin (`-S`, never argv); with no password uses `-n`.
pub async fn run_privileged(program: &str, args: &[&str], sudo_password: Option<&str>, timeout_secs: u64) -> (String, String, bool) {
    use tokio::io::AsyncWriteExt;
    let mut c;
    let mut feed: Option<String> = None;
    if is_root() {
        c = Command::new(program);
        c.args(args);
    } else {
        let sudo = which("sudo").unwrap_or_else(|| "sudo".into());
        c = Command::new(sudo);
        match sudo_password.filter(|p| !p.is_empty()) {
            Some(pw) => { c.args(["-S", "-k", "-p", ""]); feed = Some(format!("{pw}\n")); }
            None => { c.arg("-n"); }
        }
        c.arg(program).args(args);
    }
    c.env("LC_ALL", "C")
        .stdin(if feed.is_some() { Stdio::piped() } else { Stdio::null() })
        .stdout(Stdio::piped()).stderr(Stdio::piped());
    let mut child = match c.spawn() { Ok(ch) => ch, Err(e) => return (String::new(), e.to_string(), false) };
    if let (Some(data), Some(mut stdin)) = (feed, child.stdin.take()) {
        let _ = stdin.write_all(data.as_bytes()).await;
        let _ = stdin.flush().await;
        drop(stdin);
    }
    match tokio::time::timeout(std::time::Duration::from_secs(timeout_secs.max(1)), child.wait_with_output()).await {
        Ok(Ok(o)) => (String::from_utf8_lossy(&o.stdout).into_owned(), String::from_utf8_lossy(&o.stderr).into_owned(), o.status.success()),
        Ok(Err(e)) => (String::new(), e.to_string(), false),
        Err(_) => (String::new(), "command timed out".into(), false),
    }
}
