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
