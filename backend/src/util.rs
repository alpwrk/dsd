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

pub fn parse_group() -> HashMap<String, Vec<String>> {
    // group name -> members
    let mut map: HashMap<String, Vec<String>> = HashMap::new();
    let mut gid_name: HashMap<u32, String> = HashMap::new();
    if let Ok(content) = std::fs::read_to_string("/etc/group") {
        for line in content.lines() {
            let p: Vec<&str> = line.split(':').collect();
            if p.len() >= 4 {
                if let Ok(gid) = p[2].parse::<u32>() { gid_name.insert(gid, p[0].to_string()); }
                let members: Vec<String> = if p[3].is_empty() { vec![] } else { p[3].split(',').map(|s| s.to_string()).collect() };
                map.insert(p[0].to_string(), members);
            }
        }
    }
    // primary groups are resolved by caller via gid_name; expose combined helper below
    let _ = gid_name;
    map
}

pub fn primary_group_name(gid: u32) -> Option<String> {
    if let Ok(content) = std::fs::read_to_string("/etc/group") {
        for line in content.lines() {
            let p: Vec<&str> = line.split(':').collect();
            if p.len() >= 3 {
                if p[2].parse::<u32>().ok() == Some(gid) { return Some(p[0].to_string()); }
            }
        }
    }
    None
}

pub fn uid_for_user(username: &str) -> Option<u32> {
    parse_passwd().into_iter().find(|e| e.username == username).map(|e| e.uid)
}
#[allow(dead_code)]
pub fn home_for_user(username: &str) -> Option<String> {
    parse_passwd().into_iter().find(|e| e.username == username).map(|e| e.home)
}
