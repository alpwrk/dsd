use crate::models::*;
use crate::util;

pub fn host_users() -> Vec<HostUser> {
    let entries = util::parse_passwd();
    let groups_map = util::parse_group();
    let mut out = Vec::new();
    for e in entries {
        let is_human = e.uid == 0 || e.uid >= 1000;
        if !is_human { continue; }
        if e.shell.ends_with("nologin") || e.shell.ends_with("false") {
            if e.uid != 0 { continue; }
        }
        let mut groups = Vec::new();
        if let Some(g) = util::primary_group_name(e.gid) { groups.push(g); }
        for (gname, members) in &groups_map {
            if members.iter().any(|m| m == &e.username) && !groups.contains(gname) {
                groups.push(gname.clone());
            }
        }
        let linger = std::path::Path::new(&format!("/var/lib/systemd/linger/{}", e.username)).exists();
        let has_podman = std::path::Path::new(&format!("/run/user/{}/podman/podman.sock", e.uid)).exists();
        let ssh_keys_count = count_ssh_keys(&e.home);
        out.push(HostUser {
            username: e.username, uid: e.uid, gid: e.gid, home: e.home, shell: e.shell,
            groups, linger, has_podman_socket: has_podman, ssh_keys_count,
        });
    }
    out.sort_by_key(|u| u.uid);
    out
}

fn count_ssh_keys(home: &str) -> usize {
    let p = format!("{home}/.ssh/authorized_keys");
    match std::fs::read_to_string(p) {
        Ok(s) => s.lines().filter(|l| !l.trim().is_empty() && !l.trim_start().starts_with('#')).count(),
        Err(_) => 0,
    }
}

pub async fn user_systemd_units(username: &str, uid: u32) -> Vec<SystemdUnit> {
    // Try `sudo -u <user> env XDG_RUNTIME_DIR=... systemctl --user ...`
    // The `--user` flag is essential: without it this lists *system* units.
    let args = ["--user", "list-units", "--type=service", "--no-legend", "--plain", "--no-pager"];
    let (out, _err, ok) = run_as_user(username, uid, "systemctl", &args).await;
    if !ok && out.is_empty() { return vec![]; }
    parse_systemctl_table(&out)
}

async fn run_as_user(username: &str, uid: u32, program: &str, args: &[&str]) -> (String, String, bool) {
    let me = util::current_uid();
    if me == uid || util::parse_passwd().iter().all(|e| e.username != username) {
        let mut c = tokio::process::Command::new(program);
        c.args(args).env("XDG_RUNTIME_DIR", format!("/run/user/{uid}"));
        return util::run_capture(&mut c, 10).await;
    }
    if util::is_root() || util::which("sudo").is_some() {
        let sudo = util::which("sudo").unwrap_or_else(|| "sudo".into());
        let mut c = tokio::process::Command::new(&sudo);
        c.arg("-n").arg("-u").arg(username)
            .env("XDG_RUNTIME_DIR", format!("/run/user/{uid}"))
            .env("HOME", format!("/home/{username}"))
            .arg(program).args(args);
        return util::run_capture(&mut c, 10).await;
    }
    let mut c = tokio::process::Command::new(program);
    c.args(args).env("XDG_RUNTIME_DIR", format!("/run/user/{uid}"));
    util::run_capture(&mut c, 10).await
}

pub fn parse_systemctl_table(out: &str) -> Vec<SystemdUnit> {
    let mut units = Vec::new();
    for line in out.lines() {
        let parts: Vec<&str> = line.split_whitespace().collect();
        if parts.len() >= 4 {
            // NAME LOAD ACTIVE SUB DESCRIPTION...
            units.push(SystemdUnit {
                name: parts[0].to_string(), load: parts[1].to_string(), active: parts[2].to_string(),
                sub: parts[3].to_string(), description: parts[4..].join(" "),
            });
        }
    }
    units
}

pub async fn systemd_units(scope: &str, user: Option<&str>) -> Vec<SystemdUnit> {
    if scope == "user" {
        let username = user.unwrap_or("");
        if !username.is_empty() {
            if let Some(uid) = util::uid_for_user(username) {
                return user_systemd_units(username, uid).await;
            }
        }
        // Current user's units, try JSON output first
        let mut c = tokio::process::Command::new("systemctl");
        c.args(["--user", "list-units", "--output=json", "--no-pager", "--type=service"]);
        let (out, _, ok) = util::run_capture(&mut c, 10).await;
        if ok {
            if let Some(u) = parse_json_units(&out) { return u; }
        }
        return vec![];
    }
    let mut c = tokio::process::Command::new("systemctl");
    c.args(["list-units", "--output=json", "--no-pager", "--type=service"]);
    let (out, _e, ok) = util::run_capture(&mut c, 10).await;
    if ok {
        if let Some(u) = parse_json_units(&out) { return u; }
    }
    // Fallback: plain table
    let mut c = tokio::process::Command::new("systemctl");
    c.args(["list-units", "--type=service", "--no-legend", "--plain", "--no-pager"]);
    let (out, _, _ok) = util::run_capture(&mut c, 10).await;
    parse_systemctl_table(&out)
}

pub fn parse_json_units(out: &str) -> Option<Vec<SystemdUnit>> {
    let v: serde_json::Value = serde_json::from_str(out).ok()?;
    let arr = v.as_array()?;
    Some(arr.iter().map(|u| SystemdUnit {
        name: u.get("unit").or_else(|| u.get("name")).and_then(|x| x.as_str()).unwrap_or("").into(),
        load: u.get("load").and_then(|x| x.as_str()).unwrap_or("loaded").into(),
        active: u.get("active").and_then(|x| x.as_str()).unwrap_or("").into(),
        sub: u.get("sub").and_then(|x| x.as_str()).unwrap_or("").into(),
        description: u.get("description").and_then(|x| x.as_str()).unwrap_or("").into(),
    }).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parses_systemctl_table() {
        let out = "nginx.service loaded active running A high performance web server\ncron.service loaded active running Regular background program processing";
        let u = parse_systemctl_table(out);
        assert_eq!(u.len(), 2);
        assert_eq!(u[0].name, "nginx.service");
        assert_eq!(u[0].active, "active");
        assert!(u[0].description.contains("high performance"));
    }
    #[test]
    fn parses_json_units() {
        let j = r#"[{"unit":"a.service","load":"loaded","active":"active","sub":"running","description":"A"}]"#;
        let u = parse_json_units(j).unwrap();
        assert_eq!(u[0].name, "a.service");
    }
}
