use crate::models::*;
use crate::state::{AppState, InstallJob};
use crate::util;
use serde_json::Value;
use std::process::Stdio;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;

fn find_login_url(text: &str) -> Option<String> {
    text.split_whitespace()
        .map(|w| w.trim_matches(|c| c == '"' || c == '\'' || c == ')' || c == '('))
        .find(|w| w.starts_with("https://login.tailscale.com/"))
        .map(|s| s.to_string())
}

pub async fn status() -> TailscaleStatus {
    let Some(bin) = util::which("tailscale") else {
        return TailscaleStatus {
            installed: false, daemon_running: false, backend_state: "NotInstalled".into(),
            self_node: None, auth_url: None, serve_enabled: false, serve_url: None, peers: vec![],
        };
    };
    let (out, err, _ok) = util::run_program(&bin, &["status", "--json"], 6).await;
    let text = if out.trim().is_empty() { err } else { out };
    let v: Value = serde_json::from_str(&text).unwrap_or(Value::Null);
    if v.is_null() {
        // Binary exists but daemon isn't answering.
        return TailscaleStatus {
            installed: true, daemon_running: false, backend_state: "Stopped".into(),
            self_node: None, auth_url: find_login_url(&text), serve_enabled: false, serve_url: None, peers: vec![],
        };
    }
    let backend = v.get("BackendState").and_then(|x| x.as_str()).unwrap_or("Stopped").to_string();
    let self_node = v.get("Self").map(|s| TsSelf {
        hostname: s.get("HostName").and_then(|x| x.as_str()).unwrap_or("").into(),
        dns_name: s.get("DNSName").and_then(|x| x.as_str()).unwrap_or("").trim_end_matches('.').into(),
        ips: s.get("TailscaleIPs").and_then(|x| x.as_array()).map(|a| a.iter().filter_map(|i| i.as_str().map(|s| s.to_string())).collect()).unwrap_or_default(),
        os: s.get("OS").and_then(|x| x.as_str()).unwrap_or("").into(),
        online: s.get("Online").and_then(|x| x.as_bool()).unwrap_or(false),
    });
    let mut peers = Vec::new();
    if let Some(map) = v.get("Peer").and_then(|x| x.as_object()) {
        for (id, p) in map {
            let exit = p.get("ExitNode").and_then(|x| x.as_bool()).unwrap_or(false)
                || p.get("ExitNodeOption").is_some();
            peers.push(TsPeer {
                id: id.clone(),
                hostname: p.get("HostName").and_then(|x| x.as_str()).unwrap_or("").into(),
                dns_name: p.get("DNSName").and_then(|x| x.as_str()).unwrap_or("").trim_end_matches('.').into(),
                ips: p.get("TailscaleIPs").and_then(|x| x.as_array()).map(|a| a.iter().filter_map(|i| i.as_str().map(|s| s.to_string())).collect()).unwrap_or_default(),
                os: p.get("OS").and_then(|x| x.as_str()).unwrap_or("").into(),
                online: p.get("Online").and_then(|x| x.as_bool()).unwrap_or(false),
                direct: p.get("CurAddr").and_then(|x| x.as_str()).map(|s| !s.is_empty()).unwrap_or(false),
                relay: p.get("Relay").and_then(|x| x.as_str()).map(|s| s.to_string()),
                last_seen: p.get("LastSeen").and_then(|x| x.as_str()).map(|s| s.to_string()),
                exit_node: exit,
            });
        }
    }
    peers.sort_by(|a, b| a.hostname.cmp(&b.hostname));

    // Serve status (best effort)
    let (serve_enabled, serve_url) = serve_info(&bin, self_node.as_ref()).await;

    TailscaleStatus {
        installed: true,
        daemon_running: backend != "Stopped",
        backend_state: backend,
        self_node,
        auth_url: v.get("AuthURL").and_then(|x| x.as_str()).filter(|s| !s.is_empty()).map(|s| s.to_string()).or_else(|| find_login_url(&text)),
        serve_enabled,
        serve_url,
        peers,
    }
}

fn parse_serve_enabled(json: &str) -> bool {
    let v: Value = match serde_json::from_str(json) { Ok(v) => v, Err(_) => return false };
    let has_web = v.get("Web").and_then(|x| x.as_object()).map(|m| !m.is_empty()).unwrap_or(false);
    let has_tcp = v.get("TCP").and_then(|x| x.as_object()).map(|m| !m.is_empty()).unwrap_or(false);
    has_web || has_tcp
}

async fn serve_info(bin: &str, self_node: Option<&TsSelf>) -> (bool, Option<String>) {
    let (out, _, ok) = util::run_program(bin, &["serve", "status", "--json"], 5).await;
    if !ok || out.trim().is_empty() { return (false, None); }
    if parse_serve_enabled(&out) {
        let url = self_node.map(|s| format!("https://{}", s.dns_name)).filter(|u| u != "https://");
        (true, url)
    } else { (false, None) }
}

pub async fn start_install(state: &AppState) -> String {
    let job_id = uuid::Uuid::new_v4().to_string();
    {
        let mut jobs = state.jobs.lock().await;
        jobs.insert(job_id.clone(), InstallJob { lines: vec![], done: false, success: false });
    }
    let jobs = state.jobs.clone();
    let jid = job_id.clone();
    tokio::spawn(async move {
        let script = if util::is_root() {
            "curl -fsSL https://tailscale.com/install.sh | sh".to_string()
        } else {
            "curl -fsSL https://tailscale.com/install.sh | sudo -n sh".to_string()
        };
        let mut child = match Command::new("sh").arg("-c").arg(&script)
            .stdout(Stdio::piped()).stderr(Stdio::piped()).spawn() {
            Ok(c) => c,
            Err(e) => {
                let mut map = jobs.lock().await;
                if let Some(j) = map.get_mut(&jid) { j.lines.push(format!("failed to start installer: {e}")); j.done = true; j.success = false; }
                return;
            }
        };
        let stdout = child.stdout.take();
        let stderr = child.stderr.take();
        let jobs1 = jobs.clone(); let jid1 = jid.clone();
        if let Some(out) = stdout {
            tokio::spawn(async move {
                let mut reader = BufReader::new(out).lines();
                while let Ok(Some(line)) = reader.next_line().await {
                    let mut map = jobs1.lock().await;
                    if let Some(j) = map.get_mut(&jid1) { j.lines.push(line); }
                }
            });
        }
        let jobs2 = jobs.clone(); let jid2 = jid.clone();
        if let Some(err) = stderr {
            tokio::spawn(async move {
                let mut reader = BufReader::new(err).lines();
                while let Ok(Some(line)) = reader.next_line().await {
                    let mut map = jobs2.lock().await;
                    if let Some(j) = map.get_mut(&jid2) { j.lines.push(line); }
                }
            });
        }
        let status = child.wait().await;
        // Small grace period for pipe readers to flush.
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        let mut map = jobs.lock().await;
        if let Some(j) = map.get_mut(&jid) {
            j.done = true;
            j.success = status.map(|s| s.success()).unwrap_or(false);
        }
    });
    job_id
}

pub struct LoginOutcome {
    pub auth_url: Option<String>,
    pub backend_state: String,
    pub message: String,
}

pub async fn login(auth_key: Option<&str>, hostname: Option<&str>, accept_routes: bool) -> LoginOutcome {
    let Some(bin) = util::which("tailscale") else {
        return LoginOutcome { auth_url: None, backend_state: "NotInstalled".into(), message: "tailscale is not installed".into() };
    };
    let mut args: Vec<String> = vec!["up".into()];
    if let Some(k) = auth_key.filter(|s| !s.trim().is_empty()) {
        args.push(format!("--authkey={k}"));
    }
    if let Some(h) = hostname.filter(|s| !s.trim().is_empty()) {
        args.push(format!("--hostname={h}"));
    }
    if accept_routes { args.push("--accept-routes".into()); }

    let mut child = match Command::new(&bin).args(&args)
        .stdout(Stdio::piped()).stderr(Stdio::piped()).stdin(Stdio::null()).spawn() {
        Ok(c) => c,
        Err(e) => return LoginOutcome { auth_url: None, backend_state: "Stopped".into(), message: format!("failed to run tailscale up: {e}") },
    };
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<String>();
    if let Some(out) = stdout {
        let txc = tx.clone();
        tokio::spawn(async move {
            let mut r = BufReader::new(out).lines();
            while let Ok(Some(l)) = r.next_line().await { let _ = txc.send(l); }
        });
    }
    if let Some(err) = stderr {
        let txc = tx.clone();
        tokio::spawn(async move {
            let mut r = BufReader::new(err).lines();
            while let Ok(Some(l)) = r.next_line().await { let _ = txc.send(l); }
        });
    }
    drop(tx);

    let mut output = String::new();
    let mut auth_url: Option<String> = None;
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(12);
    loop {
        if auth_url.is_some() { break; }
        tokio::select! {
            line = rx.recv() => {
                match line {
                    Some(l) => { output.push_str(&l); output.push('\n'); if let Some(u) = find_login_url(&l) { auth_url = Some(u); } }
                    None => break,
                }
            }
            _ = tokio::time::sleep_until(deadline) => break,
        }
    }
    // If the process is still waiting for interactive login, stop it — the
    // GUI has the URL and can poll status / retry.
    let child_status = child.try_wait().ok().flatten();
    if child_status.is_none() {
        let _ = child.kill().await;
        let _ = child.wait().await;
        return LoginOutcome {
            backend_state: if auth_url.is_some() { "NeedsLogin".into() } else { "Running".into() },
            auth_url,
            message: if output.trim().is_empty() { "tailscale up started; open the login URL to authenticate".into() } else { output.trim().to_string() },
        };
    }
    let st = child_status;
    let ok = st.map(|s| s.success()).unwrap_or(false);
    if auth_url.is_none() { auth_url = find_login_url(&output); }
    LoginOutcome {
        auth_url: auth_url.clone(),
        backend_state: if ok { "Running".into() } else if auth_url.is_some() { "NeedsLogin".into() } else { "Stopped".into() },
        message: if output.trim().is_empty() {
            if ok { "tailscale is up".into() } else { "tailscale up exited with an error".into() }
        } else { output.trim().to_string() },
    }
}

fn format_serve_error(action: &str, stdout: &str, stderr: &str) -> String {
    let out = stdout.trim();
    let err = stderr.trim();
    let combined = match (out.is_empty(), err.is_empty()) {
        (true, true) => String::new(),
        (false, true) => out.to_string(),
        (true, false) => err.to_string(),
        (false, false) => format!("{err}\n{out}"),
    };
    if let Some(url) = find_login_url(&combined) {
        return format!("Tailscale Serve requires approval in your admin console. Visit: {url}");
    }
    if combined.is_empty() {
        format!("{action} failed with no output (check that Tailscale is running and MagicDNS + HTTPS certificates are enabled)")
    } else {
        format!("{action} failed: {combined}")
    }
}

pub async fn serve(enable: bool, port: u16) -> anyhow::Result<Option<String>> {
    let bin = util::which("tailscale").ok_or_else(|| anyhow::anyhow!("tailscale not installed"))?;
    let p = port.to_string();
    let args: Vec<&str> = if enable {
        vec!["serve", "--bg", &p]
    } else {
        vec!["serve", "reset"]
    };
    let action = if enable { "tailscale serve" } else { "tailscale serve reset" };

    // Use sudo when DSD runs unprivileged so tailscale serve does not fail with permission denied.
    let mut cmd = util::maybe_sudo(&bin, &args);
    cmd.stdout(Stdio::piped()).stderr(Stdio::piped()).stdin(Stdio::null());
    let mut child = cmd.spawn().map_err(|e| anyhow::anyhow!("failed to run {action}: {e}"))?;

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<(bool, String)>();
    if let Some(out) = stdout {
        let txc = tx.clone();
        tokio::spawn(async move {
            let mut r = BufReader::new(out).lines();
            while let Ok(Some(l)) = r.next_line().await { let _ = txc.send((false, l)); }
        });
    }
    if let Some(err) = stderr {
        let txc = tx.clone();
        tokio::spawn(async move {
            let mut r = BufReader::new(err).lines();
            while let Ok(Some(l)) = r.next_line().await { let _ = txc.send((true, l)); }
        });
    }
    drop(tx);

    let mut out_buf = String::new();
    let mut err_buf = String::new();
    let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(20);
    let mut needs_url: Option<String> = None;

    loop {
        tokio::select! {
            item = rx.recv() => {
                match item {
                    Some((is_err, line)) => {
                        if let Some(u) = find_login_url(&line) {
                            needs_url = Some(u);
                        }
                        if is_err {
                            err_buf.push_str(&line);
                            err_buf.push('\n');
                        } else {
                            out_buf.push_str(&line);
                            out_buf.push('\n');
                        }
                        if needs_url.is_some() {
                            break;
                        }
                    }
                    None => break,
                }
            }
            _ = tokio::time::sleep_until(deadline) => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                anyhow::bail!("{}", format_serve_error(&format!("{action} timed out"), &out_buf, &err_buf));
            }
        }
    }

    if let Some(url) = needs_url {
        let _ = child.kill().await;
        let _ = child.wait().await;
        anyhow::bail!("Tailscale Serve is not enabled on your tailnet. Enable it at: {url}");
    }

    let status_res = child.wait().await.map_err(|e| anyhow::anyhow!("failed waiting on {action}: {e}"))?;
    if !status_res.success() {
        anyhow::bail!("{}", format_serve_error(action, &out_buf, &err_buf));
    }

    let st = status().await;
    Ok(st.serve_url)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn extracts_login_url() {
        let s = "To authenticate, visit: https://login.tailscale.com/a/abc123XYZ";
        assert_eq!(find_login_url(s).unwrap(), "https://login.tailscale.com/a/abc123XYZ");
        assert!(find_login_url("no url here").is_none());
    }

    #[test]
    fn extracts_serve_enable_url_and_combines_output() {
        let msg = format_serve_error(
            "tailscale serve",
            "Serve is not enabled. Visit: https://login.tailscale.com/f/serve?node=abc123",
            "",
        );
        assert!(msg.contains("https://login.tailscale.com/f/serve?node=abc123"));

        let out_only = format_serve_error("tailscale serve", "HTTPS certs are disabled", "");
        assert!(out_only.contains("HTTPS certs are disabled"));

        let empty = format_serve_error("tailscale serve", "", "   ");
        assert!(empty.contains("MagicDNS"));
    }

    #[test]
    fn parses_serve_status_json() {
        assert!(parse_serve_enabled(r#"{"TCP":{"443":{"HTTPS":true}},"Web":{}}"#));
        assert!(parse_serve_enabled(r#"{"Web":{"homelab.ts.net:443":{"Handlers":{}}}}"#));
        assert!(!parse_serve_enabled(r#"{"TCP":{},"Web":{}}"#));
        assert!(!parse_serve_enabled("{}"));
        assert!(!parse_serve_enabled("not json"));
    }
}
