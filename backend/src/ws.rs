use crate::collectors::{containers as cont, system as syscoll};
use crate::state::AppState;
use axum::{
    extract::{Path, Query, State, WebSocketUpgrade},
    http::HeaderMap,
    response::Response,
};
use axum::extract::ws::{Message, WebSocket};
use futures_util::{SinkExt, StreamExt};
use portable_pty::{native_pty_system, CommandBuilder, PtySize};
use serde::Deserialize;
use std::io::{Read, Write};
use std::sync::mpsc as std_mpsc;

pub async fn ws_telemetry(
    State(state): State<AppState>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    if state.require(&headers, "viewer").is_err() {
        return axum::response::IntoResponse::into_response(crate::auth::ApiErr::unauth());
    }
    ws.on_upgrade(move |socket| async move {
        let (mut sender, mut receiver) = socket.split();
        let mut rx = state.telemetry.subscribe();
        // Send an immediate snapshot so dashboards paint instantly.
        let initial = {
            let cur = state.current.lock().unwrap();
            cur.clone()
        };
        if let Some(snap) = initial {
            if let Ok(t) = serde_json::to_string(&serde_json::json!({ "type": "metrics", "data": snap })) {
                let _ = sender.send(Message::Text(t.into())).await;
            }
        }
        loop {
            tokio::select! {
                msg = rx.recv() => {
                    match msg {
                        Ok(text) => { if sender.send(Message::Text(text.into())).await.is_err() { break; } }
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(_) => break,
                    }
                }
                incoming = receiver.next() => {
                    match incoming {
                        Some(Ok(Message::Close(_))) | None => break,
                        Some(Ok(_)) => continue,
                        Some(Err(_)) => break,
                    }
                }
            }
        }
    })
}

pub async fn ws_tailscale_install(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(job_id): Path<String>,
    ws: WebSocketUpgrade,
) -> Response {
    if state.require(&headers, "viewer").is_err() {
        return axum::response::IntoResponse::into_response(crate::auth::ApiErr::unauth());
    }
    ws.on_upgrade(move |socket| async move {
        let (mut sender, _receiver) = socket.split();
        let mut sent = 0usize;
        loop {
            let (new_lines, done, success) = {
                let jobs = state.jobs.lock().await;
                match jobs.get(&job_id) {
                    Some(j) => {
                        let slice: Vec<String> = j.lines.iter().skip(sent).cloned().collect();
                        sent += slice.len();
                        (slice, j.done, j.success)
                    }
                    None => (vec![format!("unknown job {job_id}")], true, false),
                }
            };
            for line in new_lines {
                if sender.send(Message::Text(line.into())).await.is_err() { return; }
            }
            if done {
                let _ = sender.send(Message::Text(
                    serde_json::json!({ "done": true, "success": success }).to_string().into()
                )).await;
                let _ = sender.send(Message::Close(None)).await;
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        }
    })
}

pub async fn ws_container_logs(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((runtime_id, id)): Path<(String, String)>,
    ws: WebSocketUpgrade,
) -> Response {
    if state.require(&headers, "viewer").is_err() {
        return axum::response::IntoResponse::into_response(crate::auth::ApiErr::unauth());
    }
    ws.on_upgrade(move |socket| async move {
        let (mut sender, mut receiver) = socket.split();
        let mut since = crate::models::now_ts() - 3600; // initial catch-up via tail below
        let mut first = true;
        let _ = &mut receiver;
        loop {
            if first {
                match cont::container_logs(&state, &runtime_id, &id, 200).await {
                    Ok(lines) => {
                        for l in lines {
                            if sender.send(Message::Text(l.into())).await.is_err() { return; }
                        }
                    }
                    Err(e) => {
                        let _ = sender.send(Message::Text(format!("log error: {}", e.0).into())).await;
                        return;
                    }
                }
                first = false;
                since = crate::models::now_ts();
            } else {
                // Poll incrementally using `since`
                if let Ok(rt) = cont::resolve_runtime(&state, &runtime_id).await {
                    let path = format!("/containers/{}/logs?stdout=true&stderr=true&tail=all&since={since}", cont::enc(&id));
                    if let Ok((status, body)) = cont::unix_request(&rt.socket, "GET", &path, None).await {
                        if (200..300).contains(&status) {
                            let text = cont::demux_log_stream(&body);
                            for l in text.lines() {
                                if sender.send(Message::Text(l.to_string().into())).await.is_err() { return; }
                            }
                        }
                    }
                }
                since = crate::models::now_ts();
            }
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
        }
    })
}

#[derive(Deserialize)]
pub struct TerminalQuery {
    pub mode: Option<String>,
    pub runtime_id: Option<String>,
    pub container_id: Option<String>,
}

pub async fn ws_terminal(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(q): Query<TerminalQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    if state.require(&headers, "operator").is_err() {
        return axum::response::IntoResponse::into_response(crate::auth::ApiErr::unauth());
    }
    let mode = q.mode.clone().unwrap_or_else(|| "host".into());
    let runtime_id = q.runtime_id.clone();
    let container_id = q.container_id.clone();
    ws.on_upgrade(move |socket| async move {
        handle_terminal(socket, &state, &mode, runtime_id.as_deref(), container_id.as_deref()).await;
    })
}

async fn handle_terminal(socket: WebSocket, _state: &AppState, mode: &str, runtime_id: Option<&str>, container_id: Option<&str>) {
    let (mut sender, mut receiver) = socket.split();

    let pty_system = native_pty_system();
    let pair = match pty_system.openpty(PtySize { rows: 32, cols: 120, pixel_width: 0, pixel_height: 0 }) {
        Ok(p) => p,
        Err(e) => { let _ = sender.send(Message::Text(format!("failed to open pty: {e}").into())).await; return; }
    };

    let mut cmd: CommandBuilder = if mode == "container" {
        let engine = runtime_id.map(|r| if r.starts_with("podman") { "podman" } else { "docker" }).unwrap_or("docker");
        let cid = container_id.unwrap_or("");
        let mut c = CommandBuilder::new(engine);
        c.arg("exec");
        c.arg("-it");
        c.arg(cid);
        c.arg("sh");
        c
    } else {
        let shell = std::env::var("SHELL").ok().filter(|s| !s.is_empty() && std::path::Path::new(s).exists())
            .unwrap_or_else(|| if std::path::Path::new("/bin/bash").exists() { "/bin/bash".into() } else { "/bin/sh".into() });
        let mut c = CommandBuilder::new(shell);
        c.arg("-i");
        c
    };
    cmd.env("TERM", "xterm-256color");

    let mut child = match pair.slave.spawn_command(cmd) {
        Ok(c) => c,
        Err(e) => { let _ = sender.send(Message::Text(format!("failed to spawn shell: {e}").into())).await; return; }
    };

    let mut reader = match pair.master.try_clone_reader() {
        Ok(r) => r,
        Err(e) => { let _ = sender.send(Message::Text(format!("pty reader failed: {e}").into())).await; return; }
    };
    let mut writer = match pair.master.take_writer() {
        Ok(w) => w,
        Err(e) => { let _ = sender.send(Message::Text(format!("pty writer failed: {e}").into())).await; return; }
    };

    let (tx, rx) = std_mpsc::channel::<Vec<u8>>();
    std::thread::spawn(move || {
        let mut buf = [0u8; 4096];
        loop {
            match reader.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => { if tx.send(buf[..n].to_vec()).is_err() { break; } }
                Err(_) => break,
            }
        }
    });

    let (out_tx, mut out_rx) = tokio::sync::mpsc::unbounded_channel::<Vec<u8>>();
    std::thread::spawn(move || {
        while let Ok(data) = rx.recv() {
            if out_tx.send(data).is_err() { break; }
        }
    });

    // PTY -> WS task
    let writer_task = tokio::spawn(async move {
        while let Some(data) = out_rx.recv().await {
            let text = String::from_utf8_lossy(&data).into_owned();
            // Send as binary to preserve escape sequences reasonably; WS text also works.
            if sender.send(Message::Binary(data.into())).await.is_err() {
                let _ = text;
                break;
            }
        }
    });

    // WS -> PTY loop
    let master_for_resize = pair.master;
    while let Some(Ok(msg)) = receiver.next().await {
        match msg {
            Message::Text(t) => {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&t) {
                    if v.get("type").and_then(|x| x.as_str()) == Some("resize") {
                        let cols = v.get("cols").and_then(|x| x.as_u64()).unwrap_or(120) as u16;
                        let rows = v.get("rows").and_then(|x| x.as_u64()).unwrap_or(32) as u16;
                        let _ = master_for_resize.resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 });
                        continue;
                    }
                }
                let _ = writer.write_all(t.as_bytes());
                let _ = writer.flush();
            }
            Message::Binary(b) => {
                let _ = writer.write_all(&b);
                let _ = writer.flush();
            }
            Message::Close(_) => break,
            _ => {}
        }
    }

    let _ = child.kill();
    writer_task.abort();
    let _ = syscoll::total_rx; // keep import used in release builds where needed
}
