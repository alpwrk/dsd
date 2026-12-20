use crate::auth::{ApiErr, ApiResult};
use crate::models::*;
use crate::state::AppState;
use crate::util;
use serde_json::Value;
use std::path::Path;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::UnixStream;

#[derive(Debug, Clone)]
pub struct RuntimeCandidate {
    pub id: String,
    pub engine: String,
    pub scope: String,
    pub owner: String,
    pub uid: Option<u32>,
    pub socket: String,
}

pub fn discover_candidates() -> Vec<RuntimeCandidate> {
    let mut out = Vec::new();
    let mut push = |id: &str, engine: &str, scope: &str, owner: &str, uid: Option<u32>, socket: &str| {
        if Path::new(socket).exists() && !out.iter().any(|r: &RuntimeCandidate| r.socket == socket) {
            out.push(RuntimeCandidate { id: id.into(), engine: engine.into(), scope: scope.into(), owner: owner.into(), uid, socket: socket.into() });
        }
    };
    // Env overrides first (DOCKER_HOST / PODMAN_HOST unix://...)
    for (var, engine) in [("DOCKER_HOST", "docker"), ("PODMAN_HOST", "podman")] {
        if let Ok(v) = std::env::var(var) {
            if let Some(sock) = v.strip_prefix("unix://") {
                push(&format!("{engine}-env"), engine, "system", "root", Some(0), sock);
            }
        }
    }
    push("docker-system", "docker", "system", "root", Some(0), "/var/run/docker.sock");
    push("podman-system", "podman", "system", "root", Some(0), "/run/podman/podman.sock");
    let passwd = util::parse_passwd();
    // Current user's XDG runtime
    if let Ok(xdg) = std::env::var("XDG_RUNTIME_DIR") {
        let me = util::current_uid();
        let uname = passwd.iter().find(|e| e.uid == me).map(|e| e.username.as_str()).unwrap_or("current");
        push(&format!("podman-user-{me}"), "podman", "rootless", uname, Some(me), &format!("{xdg}/podman/podman.sock"));
    }
    // Per-user rootless sockets
    for e in &passwd {
        if e.uid >= 1000 {
            push(&format!("podman-user-{}", e.uid), "podman", "rootless", &e.username, Some(e.uid),
                &format!("/run/user/{}/podman/podman.sock", e.uid));
        }
    }
    out
}

/// Minimal HTTP/1.1 client over a Unix socket (Docker/Podman compat API).
/// Handles Content-Length and chunked transfer-encoding responses.
pub async fn unix_request(socket: &str, method: &str, path: &str, body: Option<&[u8]>) -> Result<(u16, Vec<u8>), String> {
    let mut stream = UnixStream::connect(socket).await.map_err(|e| format!("connect {socket}: {e}"))?;
    let mut req = format!("{method} {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n");
    if let Some(b) = body {
        req.push_str(&format!("Content-Type: application/json\r\nContent-Length: {}\r\n", b.len()));
    } else if method == "POST" {
        req.push_str("Content-Length: 0\r\n");
    }
    req.push_str("\r\n");
    stream.write_all(req.as_bytes()).await.map_err(|e| e.to_string())?;
    if let Some(b) = body { stream.write_all(b).await.map_err(|e| e.to_string())?; }

    let mut raw = Vec::new();
    // Bound reads so a wedged daemon can't hang us forever.
    let read_fut = async {
        let mut buf = [0u8; 8192];
        loop {
            match stream.read(&mut buf).await {
                Ok(0) => break,
                Ok(n) => raw.extend_from_slice(&buf[..n]),
                Err(e) => return Err(e.to_string()),
            }
        }
        Ok::<_, String>(())
    };
    tokio::time::timeout(std::time::Duration::from_secs(30), read_fut).await.map_err(|_| "timeout talking to container runtime".to_string())??;

    // Split headers/body without copying headers to a lowercased String.
    let split = raw.windows(4).position(|w| w == b"\r\n\r\n").ok_or("malformed runtime response")?;
    let head = &raw[..split];
    let status: u16 = head
        .split(|&b| b == b'\n')
        .next()
        .and_then(|line| line.split(|&b| b == b' ' || b == b'\t').filter(|p| !p.is_empty()).nth(1))
        .and_then(|s| std::str::from_utf8(s).ok())
        .and_then(|s| s.parse().ok())
        .unwrap_or(0);
    let is_chunked = head.split(|&b| b == b'\n').any(|line| {
        let line = line.strip_suffix(b"\r").unwrap_or(line);
        if let Some(colon) = line.iter().position(|&b| b == b':') {
            let k = line[..colon].trim_ascii();
            let v = line[colon + 1..].trim_ascii();
            k.eq_ignore_ascii_case(b"transfer-encoding")
                && v.windows(7).any(|w| w.eq_ignore_ascii_case(b"chunked"))
        } else {
            false
        }
    });
    let body_bytes = if is_chunked {
        decode_chunked(&raw[split + 4..])
    } else {
        raw.drain(..split + 4);
        raw
    };
    Ok((status, body_bytes))
}

fn decode_chunked(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len());
    let mut pos = 0usize;
    while pos < data.len() {
        let Some(rel_end) = data[pos..].windows(2).position(|w| w == b"\r\n") else { break };
        let end = pos + rel_end;
        let line = &data[pos..end];
        let hex_part = line.split(|&b| b == b';').next().unwrap_or(b"").trim_ascii();
        let Ok(hex_str) = std::str::from_utf8(hex_part) else { break };
        let Ok(size) = usize::from_str_radix(hex_str, 16) else { break };
        if size == 0 { break; }
        let start = end + 2;
        let finish = start.saturating_add(size).min(data.len());
        out.extend_from_slice(&data[start..finish]);
        pos = finish.saturating_add(2);
    }
    out
}

pub async fn runtime_version(rt: &RuntimeCandidate) -> anyhow::Result<Option<String>> {
    let (status, body) = unix_request(&rt.socket, "GET", "/version", None).await.map_err(|e| anyhow::anyhow!(e))?;
    if !(200..300).contains(&status) { anyhow::bail!("runtime returned HTTP {status}"); }
    let v: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
    Ok(v.get("Version").or_else(|| v.get("version")).and_then(|x| x.as_str()).map(|s| s.to_string()))
}

pub async fn discover_runtimes(state: &AppState) -> Vec<RuntimeInfo> {
    let mut out = Vec::new();
    for cand in discover_candidates() {
        match runtime_version(&cand).await {
            Ok(version) => out.push(RuntimeInfo {
                id: cand.id.clone(), engine: cand.engine.clone(), scope: cand.scope.clone(),
                owner: cand.owner.clone(), uid: cand.uid, socket: cand.socket.clone(),
                available: true, version, error: None,
            }),
            Err(e) => out.push(RuntimeInfo {
                id: cand.id.clone(), engine: cand.engine.clone(), scope: cand.scope.clone(),
                owner: cand.owner.clone(), uid: cand.uid, socket: cand.socket.clone(),
                available: false, version: None, error: Some(e.to_string()),
            }),
        }
    }
    // Remember candidates (even unavailable ones that exist on disk) for lookups,
    // and available ones in the cache exposed to handlers.
    {
        let mut cache = state.runtimes_cache.lock().await;
        *cache = out.clone();
    }
    out
}

pub async fn resolve_runtime(state: &AppState, runtime_id: &str) -> Result<RuntimeInfo, ApiErr> {
    let runtimes = {
        let cache = state.runtimes_cache.lock().await;
        cache.clone()
    };
    if let Some(r) = runtimes.iter().find(|r| r.id == runtime_id) {
        return Ok(r.clone());
    }
    let fresh = discover_runtimes(state).await;
    fresh.into_iter().find(|r| r.id == runtime_id).ok_or_else(|| ApiErr::not_found("runtime not found"))
}

/// Demux Docker/Podman multiplexed log stream (8-byte frame headers).
/// Falls back to plain text if frames don't parse.
pub fn demux_log_stream(data: &[u8]) -> String {
    let mut out = String::new();
    let mut pos = 0usize;
    while pos + 8 <= data.len() {
        let stream_id = data[pos];
        let size = u32::from_be_bytes([data[pos + 4], data[pos + 5], data[pos + 6], data[pos + 7]]) as usize;
        if stream_id > 2 || size > 16 * 1024 * 1024 || pos + 8 + size > data.len() {
            // Not a valid frame header -> treat remainder as plain text.
            out.push_str(&String::from_utf8_lossy(&data[pos..]));
            return out;
        }
        out.push_str(&String::from_utf8_lossy(&data[pos + 8..pos + 8 + size]));
        pos += 8 + size;
    }
    if pos < data.len() {
        out.push_str(&String::from_utf8_lossy(&data[pos..]));
    }
    out
}

fn map_container(v: &Value, rt: &RuntimeInfo, update: Option<bool>) -> ContainerInfo {
    let id = v.get("Id").or_else(|| v.get("id")).and_then(|x| x.as_str()).unwrap_or("").to_string();
    let names = v.get("Names").and_then(|x| x.as_array());
    let name = names.and_then(|a| a.first()).and_then(|n| n.as_str())
        .map(|s| s.trim_start_matches('/').to_string())
        .unwrap_or_else(|| id.chars().take(12).collect());
    let image = v.get("Image").and_then(|x| x.as_str()).unwrap_or("").to_string();
    let state = v.get("State").and_then(|x| x.as_str()).unwrap_or("unknown").to_string();
    let status = v.get("Status").and_then(|x| x.as_str()).unwrap_or("").to_string();
    let created = v.get("Created").and_then(|x| x.as_i64()).unwrap_or(0);
    let mut ports = Vec::new();
    if let Some(arr) = v.get("Ports").and_then(|x| x.as_array()) {
        for p in arr {
            let privp = p.get("PrivatePort").and_then(|x| x.as_u64()).unwrap_or(0);
            let proto = p.get("Type").and_then(|x| x.as_str()).unwrap_or("tcp");
            match p.get("PublicPort").and_then(|x| x.as_u64()) {
                Some(pubp) if pubp != 0 => ports.push(format!("{pubp}->{privp}/{proto}")),
                _ => ports.push(format!("{privp}/{proto}")),
            }
        }
    }
    let stack = v.get("Labels").and_then(|l| l.get("com.docker.compose.project")).and_then(|x| x.as_str()).map(|s| s.to_string())
        .or_else(|| v.get("Labels").and_then(|l| l.get("org.opencontainers.image.title")).and_then(|x| x.as_str()).map(|s| s.to_string()));
    ContainerInfo {
        id, name, image, state, status,
        engine: rt.engine.clone(), runtime_id: rt.id.clone(), owner: rt.owner.clone(),
        stack, ports, created, update_available: update.unwrap_or(false),
    }
}

pub async fn list_containers(state: &AppState) -> Vec<ContainerInfo> {
    let runtimes = discover_runtimes(state).await;
    // Batch-load update cache once instead of issuing 2N SQLite queries.
    let updates_map: std::collections::HashMap<(String, String), bool> = state
        .db
        .list_updates()
        .into_iter()
        .map(|u| ((u.runtime_id, u.container_id), u.update_available))
        .collect();
    let mut out = Vec::new();
    for rt in runtimes.iter().filter(|r| r.available) {
        let (status, body) = match unix_request(&rt.socket, "GET", "/containers/json?all=true", None).await {
            Ok(x) => x,
            Err(_) => continue,
        };
        if !(200..300).contains(&status) { continue; }
        if let Ok(arr) = serde_json::from_slice::<Vec<Value>>(&body) {
            for v in &arr {
                let cid = v.get("Id").and_then(|x| x.as_str()).unwrap_or("");
                let short: String = cid.chars().take(12).collect();
                let upd = updates_map
                    .get(&(rt.id.clone(), cid.to_string()))
                    .copied()
                    .or_else(|| updates_map.get(&(rt.id.clone(), short)).copied());
                out.push(map_container(v, rt, upd));
            }
        }
    }
    out
}

pub async fn container_logs(state: &AppState, runtime_id: &str, id: &str, tail: usize) -> ApiResult<Vec<String>> {
    let rt = resolve_runtime(state, runtime_id).await?;
    let path = format!("/containers/{}/logs?stdout=true&stderr=true&tail={}", enc(id), tail);
    let (status, body) = unix_request(&rt.socket, "GET", &path, None).await.map_err(|e| ApiErr::internal(e))?;
    if !(200..300).contains(&status) {
        return Err(ApiErr::internal(format!("runtime HTTP {status}: {}", String::from_utf8_lossy(&body))));
    }
    let text = demux_log_stream(&body);
    Ok(text.lines().map(|s| s.to_string()).collect())
}

pub async fn container_action(state: &AppState, runtime_id: &str, id: &str, action: &str) -> ApiResult<()> {
    let rt = resolve_runtime(state, runtime_id).await?;
    let (method, path) = match action {
        "start" => ("POST", format!("/containers/{}/start", enc(id))),
        "stop" => ("POST", format!("/containers/{}/stop", enc(id))),
        "restart" => ("POST", format!("/containers/{}/restart", enc(id))),
        "pause" => ("POST", format!("/containers/{}/pause", enc(id))),
        "unpause" => ("POST", format!("/containers/{}/unpause", enc(id))),
        "remove" => ("DELETE", format!("/containers/{}?force=true", enc(id))),
        _ => return Err(ApiErr::bad("unsupported action")),
    };
    let (status, body) = unix_request(&rt.socket, method, &path, None).await.map_err(|e| ApiErr::internal(e))?;
    if !(200..300).contains(&status) && status != 304 {
        return Err(ApiErr::internal(format!("runtime HTTP {status}: {}", String::from_utf8_lossy(&body))));
    }
    Ok(())
}

pub fn enc(s: &str) -> String {
    // Container ids/names are URL-safe in practice; encode path separators defensively.
    s.replace('/', "%2F").replace('?', "%3F").replace('#', "%23").replace(' ', "%20")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn demux_plain_and_framed() {
        assert_eq!(demux_log_stream(b"hello\n"), "hello\n");
        let mut framed = Vec::new();
        framed.push(1u8); framed.extend_from_slice(&[0, 0, 0]);
        framed.extend_from_slice(&5u32.to_be_bytes());
        framed.extend_from_slice(b"hello");
        assert_eq!(demux_log_stream(&framed), "hello");
    }
    #[test]
    fn chunked_decode() {
        let d = b"5\r\nhello\r\n0\r\n\r\n";
        assert_eq!(decode_chunked(d), b"hello".to_vec());
    }
}
