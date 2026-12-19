use crate::models::now_ts;
use crate::state::AppState;
use crate::util;
use portable_pty::{native_pty_system, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{Read, Write};
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};
use std::sync::{Arc, Mutex};
use tokio::sync::broadcast;

const MAX_SCROLLBACK_BYTES: usize = 256 * 1024;
pub const DEFAULT_IDLE_TIMEOUT_MINUTES: u64 = 180; // 3 hours

#[derive(Debug, Clone, Serialize)]
pub struct TerminalSessionInfo {
    pub id: String,
    pub mode: String,
    pub runtime_id: Option<String>,
    pub container_id: Option<String>,
    pub user: Option<String>,
    pub label: String,
    pub sublabel: String,
    pub created_at: i64,
    pub last_activity: i64,
    pub idle_secs: i64,
    pub alive: bool,
}

pub struct TerminalSession {
    pub id: String,
    pub mode: String,
    pub runtime_id: Option<String>,
    pub container_id: Option<String>,
    pub user: Option<String>,
    pub label: String,
    pub sublabel: String,
    pub created_at: i64,
    pub last_activity: AtomicI64,
    pub alive: AtomicBool,
    pub output_tx: broadcast::Sender<Vec<u8>>,
    scrollback: Mutex<Vec<u8>>,
    writer: Mutex<Option<Box<dyn Write + Send>>>,
    master: Mutex<Option<Box<dyn MasterPty + Send>>>,
    child: Mutex<Option<Box<dyn portable_pty::Child + Send + Sync>>>,
}

impl TerminalSession {
    pub fn touch(&self) {
        self.last_activity.store(now_ts(), Ordering::Relaxed);
    }

    pub fn append_scrollback(&self, data: &[u8]) {
        if let Ok(mut buf) = self.scrollback.lock() {
            buf.extend_from_slice(data);
            if buf.len() > MAX_SCROLLBACK_BYTES {
                let drop = buf.len() - MAX_SCROLLBACK_BYTES;
                buf.drain(0..drop);
            }
        }
    }

    pub fn snapshot_scrollback(&self) -> Vec<u8> {
        self.scrollback.lock().map(|b| b.clone()).unwrap_or_default()
    }

    pub fn write_input(&self, data: &[u8]) -> Result<(), String> {
        self.touch();
        let mut guard = self.writer.lock().map_err(|_| "writer poisoned".to_string())?;
        if let Some(w) = guard.as_mut() {
            w.write_all(data).map_err(|e| e.to_string())?;
            let _ = w.flush();
            Ok(())
        } else {
            Err("session closed".into())
        }
    }

    pub fn resize(&self, cols: u16, rows: u16) {
        if cols == 0 || rows == 0 {
            return;
        }
        if let Ok(guard) = self.master.lock() {
            if let Some(m) = guard.as_ref() {
                let _ = m.resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 });
            }
        }
    }

    pub fn kill(&self) {
        self.alive.store(false, Ordering::Relaxed);
        if let Ok(mut w) = self.writer.lock() {
            *w = None;
        }
        if let Ok(mut c) = self.child.lock() {
            if let Some(mut child) = c.take() {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        if let Ok(mut m) = self.master.lock() {
            *m = None;
        }
    }

    pub fn info(&self) -> TerminalSessionInfo {
        let now = now_ts();
        let last = self.last_activity.load(Ordering::Relaxed);
        TerminalSessionInfo {
            id: self.id.clone(),
            mode: self.mode.clone(),
            runtime_id: self.runtime_id.clone(),
            container_id: self.container_id.clone(),
            user: self.user.clone(),
            label: self.label.clone(),
            sublabel: self.sublabel.clone(),
            created_at: self.created_at,
            last_activity: last,
            idle_secs: (now - last).max(0),
            alive: self.alive.load(Ordering::Relaxed),
        }
    }
}

#[derive(Default)]
pub struct TerminalManager {
    sessions: tokio::sync::Mutex<HashMap<String, Arc<TerminalSession>>>,
}

impl TerminalManager {
    pub fn new() -> Self {
        Self { sessions: tokio::sync::Mutex::new(HashMap::new()) }
    }

    pub async fn list(&self) -> Vec<TerminalSessionInfo> {
        let guard = self.sessions.lock().await;
        let mut out: Vec<TerminalSessionInfo> = guard.values().map(|s| s.info()).collect();
        out.sort_by_key(|s| s.created_at);
        out
    }

    #[allow(dead_code)]
    pub async fn get(&self, id: &str) -> Option<Arc<TerminalSession>> {
        let guard = self.sessions.lock().await;
        guard.get(id).cloned()
    }

    pub async fn remove(&self, id: &str) -> bool {
        let sess = {
            let mut guard = self.sessions.lock().await;
            guard.remove(id)
        };
        if let Some(s) = sess {
            s.kill();
            true
        } else {
            false
        }
    }

    pub async fn get_or_create(
        &self,
        state: &AppState,
        session_id: Option<&str>,
        mode: &str,
        runtime_id: Option<&str>,
        container_id: Option<&str>,
        target_user: Option<&str>,
        label: Option<&str>,
        cols: u16,
        rows: u16,
    ) -> Result<(Arc<TerminalSession>, bool), String> {
        if let Some(sid) = session_id.filter(|s| !s.is_empty()) {
            let guard = self.sessions.lock().await;
            if let Some(existing) = guard.get(sid) {
                if existing.alive.load(Ordering::Relaxed) {
                    existing.touch();
                    return Ok((existing.clone(), true));
                }
            }
        }

        let id = session_id
            .filter(|s| !s.is_empty() && s.len() <= 80 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == ':'))
            .map(|s| s.to_string())
            .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());

        let (resolved_user, resolved_label, resolved_sublabel) = if mode == "container" {
            let cid = container_id.unwrap_or("");
            let rid = runtime_id.unwrap_or("");
            let short: String = cid.chars().take(10).collect();
            (
                None,
                label.filter(|s| !s.is_empty()).map(|s| s.to_string()).unwrap_or_else(|| format!("container {short}")),
                format!("{rid} · {short}"),
            )
        } else if mode == "user" {
            let uname = target_user.map(str::trim).filter(|s| !s.is_empty())
                .ok_or_else(|| "missing username".to_string())?;
            let entry = util::parse_passwd()
                .into_iter()
                .find(|e| e.username == uname)
                .ok_or_else(|| format!("Linux user '{uname}' not found"))?;
            let host = gethostname_short();
            (
                Some(entry.username.clone()),
                label.filter(|s| !s.is_empty()).map(|s| s.to_string()).unwrap_or_else(|| entry.username.clone()),
                format!("{}@{host}", entry.username),
            )
        } else {
            let host = gethostname_short();
            let current = current_username();
            (
                Some(current.clone()),
                label.filter(|s| !s.is_empty()).map(|s| s.to_string()).unwrap_or_else(|| current.clone()),
                format!("{current}@{host}"),
            )
        };

        let pty_system = native_pty_system();
        let pair = pty_system
            .openpty(PtySize { rows: rows.max(10), cols: cols.max(20), pixel_width: 0, pixel_height: 0 })
            .map_err(|e| format!("failed to open pty: {e}"))?;

        let cmd = build_command(state, mode, runtime_id, container_id, resolved_user.as_deref()).await?;
        let child = pair.slave.spawn_command(cmd).map_err(|e| format!("failed to spawn shell: {e}"))?;
        drop(pair.slave);

        let mut reader = pair.master.try_clone_reader().map_err(|e| format!("pty reader failed: {e}"))?;
        let writer = pair.master.take_writer().map_err(|e| format!("pty writer failed: {e}"))?;

        let (output_tx, _) = broadcast::channel(512);
        let now = now_ts();
        let sess = Arc::new(TerminalSession {
            id: id.clone(),
            mode: mode.to_string(),
            runtime_id: runtime_id.map(|s| s.to_string()),
            container_id: container_id.map(|s| s.to_string()),
            user: resolved_user,
            label: resolved_label,
            sublabel: resolved_sublabel,
            created_at: now,
            last_activity: AtomicI64::new(now),
            alive: AtomicBool::new(true),
            output_tx,
            scrollback: Mutex::new(Vec::new()),
            writer: Mutex::new(Some(writer)),
            master: Mutex::new(Some(pair.master)),
            child: Mutex::new(Some(child)),
        });

        let sess_reader = sess.clone();
        std::thread::spawn(move || {
            let mut buf = [0u8; 4096];
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        let chunk = buf[..n].to_vec();
                        sess_reader.append_scrollback(&chunk);
                        sess_reader.touch();
                        let _ = sess_reader.output_tx.send(chunk);
                    }
                    Err(_) => break,
                }
            }
            sess_reader.alive.store(false, Ordering::Relaxed);
            let _ = sess_reader.output_tx.send(b"\r\n\x1b[33m[session ended]\x1b[0m\r\n".to_vec());
        });

        let mut guard = self.sessions.lock().await;
        if let Some(old) = guard.insert(id, sess.clone()) {
            old.kill();
        }
        Ok((sess, false))
    }

    pub async fn reap_idle(&self, timeout_secs: i64) -> usize {
        let now = now_ts();
        let to_kill: Vec<String> = {
            let guard = self.sessions.lock().await;
            guard
                .iter()
                .filter(|(_, s)| {
                    let last = s.last_activity.load(Ordering::Relaxed);
                    let expired = timeout_secs > 0 && (now - last) >= timeout_secs;
                    expired || !s.alive.load(Ordering::Relaxed) && (now - last) >= 300
                })
                .map(|(id, _)| id.clone())
                .collect()
        };
        let mut count = 0;
        for id in to_kill {
            if self.remove(&id).await {
                count += 1;
            }
        }
        count
    }
}

fn gethostname_short() -> String {
    std::fs::read_to_string("/etc/hostname")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "host".into())
}

fn current_username() -> String {
    let uid = util::current_uid();
    util::parse_passwd()
        .into_iter()
        .find(|e| e.uid == uid)
        .map(|e| e.username)
        .or_else(|| std::env::var("USER").ok().filter(|s| !s.is_empty()))
        .unwrap_or_else(|| if uid == 0 { "root".into() } else { "user".into() })
}

async fn build_command(
    state: &AppState,
    mode: &str,
    runtime_id: Option<&str>,
    container_id: Option<&str>,
    target_user: Option<&str>,
) -> Result<CommandBuilder, String> {
    let mut cmd = if mode == "container" {
        let cid = container_id.unwrap_or("");
        let rt_opt = if let Some(rid) = runtime_id {
            crate::collectors::containers::resolve_runtime(state, rid).await.ok()
        } else {
            None
        };
        let engine = rt_opt
            .as_ref()
            .map(|r| r.engine.as_str())
            .or_else(|| runtime_id.map(|r| if r.starts_with("podman") { "podman" } else { "docker" }))
            .unwrap_or("docker");
        let owner = rt_opt.as_ref().map(|r| r.owner.as_str()).unwrap_or("root");
        let uid = rt_opt.as_ref().and_then(|r| r.uid).unwrap_or(0);
        let needs_hop = owner != "root" && util::current_uid() != uid;
        let exec_sh = "if command -v bash >/dev/null 2>&1; then exec bash -i; else exec sh -i; fi";

        if needs_hop {
            if let Some(sudo) = util::which("sudo") {
                let mut c = CommandBuilder::new(sudo);
                c.args(["-n", "-u", owner]);
                c.env("XDG_RUNTIME_DIR", format!("/run/user/{uid}"));
                let home = util::parse_passwd()
                    .into_iter()
                    .find(|e| e.username == owner)
                    .map(|e| e.home)
                    .unwrap_or_else(|| format!("/home/{owner}"));
                c.env("HOME", home);
                c.args([engine, "exec", "-it", cid, "sh", "-c", exec_sh]);
                c
            } else {
                let mut c = CommandBuilder::new(engine);
                c.args(["exec", "-it", cid, "sh", "-c", exec_sh]);
                c
            }
        } else {
            let mut c = CommandBuilder::new(engine);
            c.args(["exec", "-it", cid, "sh", "-c", exec_sh]);
            c
        }
    } else if mode == "user" {
        let uname = target_user.ok_or_else(|| "missing username".to_string())?;
        let entry = util::parse_passwd()
            .into_iter()
            .find(|e| e.username == uname)
            .ok_or_else(|| format!("Linux user '{uname}' not found"))?;
        if entry.uid == util::current_uid() {
            let shell = if !entry.shell.is_empty() && std::path::Path::new(&entry.shell).exists() {
                entry.shell.clone()
            } else {
                "/bin/sh".into()
            };
            let mut c = CommandBuilder::new(shell);
            c.arg("-i");
            c
        } else if util::is_root() {
            if let Some(su) = util::which("su") {
                let mut c = CommandBuilder::new(su);
                c.args(["-", &entry.username]);
                c
            } else if let Some(sudo) = util::which("sudo") {
                let mut c = CommandBuilder::new(sudo);
                c.args(["-u", &entry.username, "-i"]);
                c
            } else {
                return Err("neither su nor sudo is available to switch users".into());
            }
        } else if let Some(sudo) = util::which("sudo") {
            let mut c = CommandBuilder::new(sudo);
            c.args(["-n", "-u", &entry.username, "-i"]);
            c
        } else {
            return Err(format!("cannot switch to user '{uname}' without sudo or root"));
        }
    } else {
        let shell = std::env::var("SHELL")
            .ok()
            .filter(|s| !s.is_empty() && std::path::Path::new(s).exists())
            .unwrap_or_else(|| {
                if std::path::Path::new("/bin/bash").exists() {
                    "/bin/bash".into()
                } else {
                    "/bin/sh".into()
                }
            });
        let mut c = CommandBuilder::new(shell);
        c.arg("-i");
        c
    };
    cmd.env("TERM", "xterm-256color");
    Ok(cmd)
}

pub fn terminal_timeout_minutes(state: &AppState) -> u64 {
    state
        .db
        .setting_get("terminal_idle_timeout_minutes")
        .and_then(|v| v.parse::<u64>().ok())
        .filter(|&v| (1..=1440).contains(&v))
        .unwrap_or(DEFAULT_IDLE_TIMEOUT_MINUTES)
}

pub async fn run_terminal_reaper(state: AppState) {
    let mut ticker = tokio::time::interval(std::time::Duration::from_secs(30));
    ticker.tick().await;
    loop {
        tokio::select! {
            _ = ticker.tick() => {
                let timeout_secs = (terminal_timeout_minutes(&state) as i64) * 60;
                let reaped = state.terminals.reap_idle(timeout_secs).await;
                if reaped > 0 {
                    tracing::info!(reaped, timeout_secs, "reaped idle terminal sessions");
                }
            }
            _ = state.settings_changed.notified() => {
                let timeout_secs = (terminal_timeout_minutes(&state) as i64) * 60;
                let _ = state.terminals.reap_idle(timeout_secs).await;
            }
        }
    }
}
