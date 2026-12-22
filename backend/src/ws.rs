use crate::collectors::containers as cont;
use crate::state::AppState;
use axum::{
    extract::{Path, Query, State, WebSocketUpgrade},
    http::HeaderMap,
    response::Response,
};
use axum::extract::ws::{Message, WebSocket};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;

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
            #[derive(serde::Serialize)]
            struct Envelope<'a, T> {
                r#type: &'static str,
                data: &'a T,
            }
            if let Ok(t) = serde_json::to_string(&Envelope { r#type: "metrics", data: &snap }) {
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

pub async fn ws_deploy(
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
            let (new_events, done) = {
                let jobs = state.deploy_jobs.lock().await;
                match jobs.get(&job_id) {
                    Some(j) => {
                        let slice: Vec<serde_json::Value> = j.events.iter().skip(sent).cloned().collect();
                        sent += slice.len();
                        (slice, j.done)
                    }
                    None => (
                        vec![serde_json::json!({
                            "type": "done",
                            "ok": false,
                            "deployed": false,
                            "error": format!("unknown deploy job {job_id}")
                        })],
                        true,
                    ),
                }
            };
            for ev in new_events {
                if sender.send(Message::Text(ev.to_string().into())).await.is_err() {
                    return;
                }
            }
            if done {
                let _ = sender.send(Message::Close(None)).await;
                return;
            }
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        }
    })
}

#[derive(Deserialize)]
pub struct LogStreamQuery {
    pub tail: Option<usize>,
    pub since: Option<i64>,
    pub timestamps: Option<bool>,
    pub stdout: Option<bool>,
    pub stderr: Option<bool>,
    pub follow: Option<bool>,
}

pub async fn ws_container_logs(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((runtime_id, id)): Path<(String, String)>,
    Query(q): Query<LogStreamQuery>,
    ws: WebSocketUpgrade,
) -> Response {
    if state.require(&headers, "viewer").is_err() {
        return axum::response::IntoResponse::into_response(crate::auth::ApiErr::unauth());
    }
    let tail = q.tail.unwrap_or(200).min(10_000);
    let since = q.since.unwrap_or(0);
    let timestamps = q.timestamps.unwrap_or(true);
    let stdout = q.stdout.unwrap_or(true);
    let stderr = q.stderr.unwrap_or(true);
    let follow = q.follow.unwrap_or(true);

    ws.on_upgrade(move |socket| async move {
        let (mut sender, mut receiver) = socket.split();
        let rt = match cont::resolve_runtime(&state, &runtime_id).await {
            Ok(r) => r,
            Err(e) => {
                let _ = sender.send(Message::Text(format!("log error: {}", e.0).into())).await;
                let _ = sender.send(Message::Close(None)).await;
                return;
            }
        };

        let mut path = format!(
            "/containers/{}/logs?stdout={stdout}&stderr={stderr}&follow={follow}&timestamps={timestamps}&tail={tail}",
            cont::enc(&id)
        );
        if since > 0 {
            path.push_str(&format!("&since={since}"));
        }

        let mut stream = match cont::unix_stream(&rt.socket, "GET", &path, None).await {
            Ok(s) => s,
            Err(e) => {
                let _ = sender.send(Message::Text(format!("log error: {e}").into())).await;
                let _ = sender.send(Message::Close(None)).await;
                return;
            }
        };
        if !(200..300).contains(&stream.status) {
            let mut err_buf = Vec::new();
            while let Ok(Some(c)) = stream.next_chunk().await {
                err_buf.extend_from_slice(&c);
                if err_buf.len() > 2048 {
                    break;
                }
            }
            let _ = sender
                .send(Message::Text(format!("log error: HTTP {} {}", stream.status, String::from_utf8_lossy(&err_buf)).into()))
                .await;
            let _ = sender.send(Message::Close(None)).await;
            return;
        }

        #[derive(serde::Serialize)]
        struct LogEntry {
            s: u8,
            #[serde(skip_serializing_if = "Option::is_none")]
            t: Option<String>,
            l: String,
        }

        let mut decoder = cont::LogFrameDecoder::new();
        let mut pending: Vec<LogEntry> = Vec::with_capacity(64);
        let mut partial_by_stream: [String; 3] = [String::new(), String::new(), String::new()];
        let mut flush_tick = tokio::time::interval(std::time::Duration::from_millis(40));
        flush_tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);

        let push_chunk = |sid: u8, chunk: String, partial: &mut [String; 3], out: &mut Vec<LogEntry>| {
            let idx = (sid as usize).min(2);
            partial[idx].push_str(&chunk);
            while let Some(nl) = partial[idx].find('\n') {
                let mut line: String = partial[idx].drain(..nl + 1).collect();
                if line.ends_with('\n') { line.pop(); }
                if line.ends_with('\r') { line.pop(); }
                let (ts, body) = cont::split_log_timestamp(&line);
                out.push(LogEntry {
                    s: if sid == 2 { 2 } else { 1 },
                    t: ts.map(|s| s.to_string()),
                    l: body.to_string(),
                });
            }
        };

        let send_batch = |pending: &mut Vec<LogEntry>| -> Option<String> {
            if pending.is_empty() {
                return None;
            }
            let json = serde_json::to_string(&pending).ok();
            pending.clear();
            json
        };

        loop {
            tokio::select! {
                chunk = stream.next_chunk() => {
                    match chunk {
                        Ok(Some(bytes)) => {
                            for (sid, text) in decoder.push(&bytes) {
                                push_chunk(sid, text, &mut partial_by_stream, &mut pending);
                            }
                            if pending.len() >= 128 {
                                if let Some(frame) = send_batch(&mut pending) {
                                    if sender.send(Message::Text(frame.into())).await.is_err() {
                                        break;
                                    }
                                }
                            }
                        }
                        Ok(None) | Err(_) => {
                            for (sid, text) in decoder.flush() {
                                push_chunk(sid, text, &mut partial_by_stream, &mut pending);
                            }
                            for sid in 0u8..3u8 {
                                let rem = std::mem::take(&mut partial_by_stream[sid as usize]);
                                if !rem.is_empty() {
                                    let trimmed = rem.trim_end_matches('\r');
                                    let (ts, body) = cont::split_log_timestamp(trimmed);
                                    pending.push(LogEntry {
                                        s: if sid == 2 { 2 } else { 1 },
                                        t: ts.map(|s| s.to_string()),
                                        l: body.to_string(),
                                    });
                                }
                            }
                            if let Some(frame) = send_batch(&mut pending) {
                                let _ = sender.send(Message::Text(frame.into())).await;
                            }
                            let _ = sender.send(Message::Close(None)).await;
                            break;
                        }
                    }
                }
                _ = flush_tick.tick() => {
                    if let Some(frame) = send_batch(&mut pending) {
                        if sender.send(Message::Text(frame.into())).await.is_err() {
                            break;
                        }
                    }
                }
                incoming = receiver.next() => {
                    match incoming {
                        Some(Ok(Message::Close(_))) | None => break,
                        Some(Ok(Message::Ping(p))) => {
                            if sender.send(Message::Pong(p)).await.is_err() {
                                break;
                            }
                        }
                        Some(Ok(_)) => continue,
                        Some(Err(_)) => break,
                    }
                }
            }
        }
        // Dropping `stream` immediately closes the Unix socket to the daemon — zero leaked polls.
    })
}

pub async fn ws_container_events(
    State(state): State<AppState>,
    headers: HeaderMap,
    ws: WebSocketUpgrade,
) -> Response {
    if state.require(&headers, "viewer").is_err() {
        return axum::response::IntoResponse::into_response(crate::auth::ApiErr::unauth());
    }
    ws.on_upgrade(move |socket| async move {
        let (mut sender, mut receiver) = socket.split();
        let mut rx = state.container_events.subscribe();
        loop {
            tokio::select! {
                ev = rx.recv() => {
                    match ev {
                        Ok(text) => {
                            if sender.send(Message::Text(text.into())).await.is_err() {
                                break;
                            }
                        }
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(_) => break,
                    }
                }
                incoming = receiver.next() => {
                    match incoming {
                        Some(Ok(Message::Close(_))) | None => break,
                        Some(Ok(Message::Ping(p))) => {
                            if sender.send(Message::Pong(p)).await.is_err() {
                                break;
                            }
                        }
                        Some(Ok(_)) => continue,
                        Some(Err(_)) => break,
                    }
                }
            }
        }
    })
}

#[derive(Deserialize)]
pub struct TerminalQuery {
    pub session_id: Option<String>,
    pub mode: Option<String>,
    pub runtime_id: Option<String>,
    pub container_id: Option<String>,
    pub user: Option<String>,
    pub label: Option<String>,
    pub cols: Option<u16>,
    pub rows: Option<u16>,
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
    let session_id = q.session_id.clone();
    let mode = q.mode.clone().unwrap_or_else(|| "host".into());
    let runtime_id = q.runtime_id.clone();
    let container_id = q.container_id.clone();
    let target_user = q.user.clone();
    let label = q.label.clone();
    let cols = q.cols.unwrap_or(120);
    let rows = q.rows.unwrap_or(32);
    ws.on_upgrade(move |socket| async move {
        handle_terminal(
            socket,
            &state,
            session_id.as_deref(),
            &mode,
            runtime_id.as_deref(),
            container_id.as_deref(),
            target_user.as_deref(),
            label.as_deref(),
            cols,
            rows,
        )
        .await;
    })
}

async fn handle_terminal(
    socket: WebSocket,
    state: &AppState,
    session_id: Option<&str>,
    mode: &str,
    runtime_id: Option<&str>,
    container_id: Option<&str>,
    target_user: Option<&str>,
    label: Option<&str>,
    cols: u16,
    rows: u16,
) {
    let (mut sender, mut receiver) = socket.split();

    let (sess, reattached) = match state
        .terminals
        .get_or_create(state, session_id, mode, runtime_id, container_id, target_user, label, cols, rows)
        .await
    {
        Ok(res) => res,
        Err(e) => {
            let _ = sender.send(Message::Text(format!("{e}\r\n").into())).await;
            return;
        }
    };

    // Inform client of the canonical session ID (for persistence across tabs/reloads).
    let meta = serde_json::json!({
        "type": "session",
        "session_id": sess.id,
        "reattached": reattached,
        "alive": sess.alive.load(std::sync::atomic::Ordering::Relaxed),
    });
    if sender.send(Message::Text(meta.to_string().into())).await.is_err() {
        return;
    }

    // Subscribe BEFORE snapshotting scrollback to minimize lost bytes.
    let mut rx = sess.output_tx.subscribe();
    if reattached {
        let hist = sess.snapshot_scrollback();
        if !hist.is_empty() {
            if sender.send(Message::Binary(hist.into())).await.is_err() {
                return;
            }
        }
    }

    // PTY broadcast -> WS task
    let writer_task = tokio::spawn(async move {
        loop {
            match rx.recv().await {
                Ok(data) => {
                    if sender.send(Message::Binary(data.into())).await.is_err() {
                        break;
                    }
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                Err(_) => break,
            }
        }
    });

    // WS -> PTY loop (disconnecting NEVER kills the PTY — it stays alive until explicit close or idle timeout).
    while let Some(Ok(msg)) = receiver.next().await {
        match msg {
            Message::Text(t) => {
                if let Ok(v) = serde_json::from_str::<serde_json::Value>(&t) {
                    if v.get("type").and_then(|x| x.as_str()) == Some("resize") {
                        let cols = v.get("cols").and_then(|x| x.as_u64()).unwrap_or(120) as u16;
                        let rows = v.get("rows").and_then(|x| x.as_u64()).unwrap_or(32) as u16;
                        sess.resize(cols, rows);
                        sess.touch();
                        continue;
                    }
                }
                if sess.write_input(t.as_bytes()).is_err() {
                    break;
                }
            }
            Message::Binary(b) => {
                if sess.write_input(&b).is_err() {
                    break;
                }
            }
            Message::Close(_) => break,
            _ => {}
        }
    }

    sess.touch();
    writer_task.abort();
}
