use crate::models::*;
use rusqlite::{params, Connection};
use std::path::Path;
use std::sync::Mutex;

pub struct Db {
    pub conn: Mutex<Connection>,
}

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'viewer',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions(
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_log(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS metrics_history(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  timestamp INTEGER NOT NULL,
  cpu_pct REAL NOT NULL,
  mem_pct REAL NOT NULL,
  net_rx INTEGER NOT NULL DEFAULT 0,
  net_tx INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_metrics_ts ON metrics_history(timestamp);
CREATE TABLE IF NOT EXISTS bookmarks(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'General',
  icon TEXT NOT NULL DEFAULT '',
  check_enabled INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'unknown',
  latency_ms INTEGER,
  uptime_24h REAL
);
CREATE TABLE IF NOT EXISTS alert_rules(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  metric TEXT NOT NULL DEFAULT 'cpu_pct',
  operator TEXT NOT NULL DEFAULT '>=',
  threshold REAL NOT NULL DEFAULT 90,
  duration_secs INTEGER NOT NULL DEFAULT 60,
  severity TEXT NOT NULL DEFAULT 'warning',
  enabled INTEGER NOT NULL DEFAULT 1,
  webhook_id INTEGER,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS alert_events(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_id INTEGER,
  name TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL,
  value REAL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS webhooks(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  url TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'generic',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings(
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS update_cache(
  runtime_id TEXT NOT NULL,
  container_id TEXT NOT NULL,
  image TEXT NOT NULL DEFAULT '',
  local_digest TEXT,
  remote_digest TEXT,
  update_available INTEGER NOT NULL DEFAULT 0,
  checked_at TEXT,
  PRIMARY KEY(runtime_id, container_id)
);
CREATE TABLE IF NOT EXISTS file_colors(
  path TEXT PRIMARY KEY,
  color TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
"#;

/// Additive migrations for databases created before a column existed.
/// Each ALTER is ignored when the column is already present (fresh DBs
/// already get the column from SCHEMA above).
fn migrate(conn: &Connection) {
    let _ = conn.execute("ALTER TABLE alert_rules ADD COLUMN duration_secs INTEGER NOT NULL DEFAULT 60", []);
    let _ = conn.execute("ALTER TABLE alert_rules ADD COLUMN severity TEXT NOT NULL DEFAULT 'warning'", []);
    let _ = conn.execute("ALTER TABLE webhooks ADD COLUMN kind TEXT NOT NULL DEFAULT 'generic'", []);
    let _ = conn.execute("ALTER TABLE webhooks ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1", []);
    // Backfill webhook kinds for rows saved before `kind` was persisted.
    let _ = conn.execute("UPDATE webhooks SET kind='discord' WHERE kind='generic' AND url LIKE '%discord.com/api/webhooks%'", []);
    let _ = conn.execute("UPDATE webhooks SET kind='telegram' WHERE kind='generic' AND url LIKE '%api.telegram.org/bot%'", []);
    let _ = conn.execute("UPDATE webhooks SET kind='gotify' WHERE kind='generic' AND url LIKE '%/message?token=%'", []);
}

impl Db {
    pub fn open(path: &Path) -> anyhow::Result<Self> {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent).ok();
            }
        }
        let conn = Connection::open(path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        conn.execute_batch(SCHEMA)?;
        migrate(&conn);
        Ok(Self { conn: Mutex::new(conn) })
    }

    #[cfg(test)]
    pub fn open_in_memory() -> anyhow::Result<Self> {
        let conn = Connection::open_in_memory()?;
        conn.execute_batch(SCHEMA)?;
        migrate(&conn);
        Ok(Self { conn: Mutex::new(conn) })
    }

    fn lock(&self) -> anyhow::Result<std::sync::MutexGuard<'_, Connection>> {
        Ok(self.conn.lock().map_err(|e| anyhow::anyhow!("db lock poisoned: {e}"))?)
    }

    pub fn needs_setup(&self) -> bool {
        let c = self.lock().unwrap();
        let n: i64 = c.query_row("SELECT COUNT(*) FROM users", [], |r| r.get(0)).unwrap_or(0);
        n == 0
    }

    #[cfg(test)]
    pub fn count_users(&self) -> i64 {
        let c = self.lock().unwrap();
        c.query_row("SELECT COUNT(*) FROM users", [], |r| r.get::<_, i64>(0)).unwrap_or(0)
    }

    pub fn create_user(&self, username: &str, hash: &str, role: &str) -> anyhow::Result<UserInfo> {
        let c = self.lock()?;
        let created = now_rfc3339();
        c.execute("INSERT INTO users(username,password_hash,role,created_at) VALUES(?1,?2,?3,?4)",
            params![username, hash, role, created])?;
        let id = c.last_insert_rowid();
        Ok(UserInfo { id, username: username.into(), role: role.into(), created_at: created })
    }

    pub fn get_user_by_name(&self, username: &str) -> Option<(UserInfo, String)> {
        let c = self.lock().ok()?;
        let mut stmt = c.prepare("SELECT id,username,password_hash,role,created_at FROM users WHERE username=?1").ok()?;
        let row = stmt.query_row(params![username], |r| {
            Ok((UserInfo { id: r.get(0)?, username: r.get(1)?, role: r.get(3)?, created_at: r.get(4)? }, r.get::<_, String>(2)?))
        }).ok()?;
        Some(row)
    }

    pub fn get_user_by_id(&self, id: i64) -> Option<UserInfo> {
        let c = self.lock().ok()?;
        let mut stmt = c.prepare("SELECT id,username,role,created_at FROM users WHERE id=?1").ok()?;
        stmt.query_row(params![id], |r| Ok(UserInfo { id: r.get(0)?, username: r.get(1)?, role: r.get(2)?, created_at: r.get(3)? })).ok()
    }

    pub fn list_users(&self) -> Vec<UserInfo> {
        let c = self.lock().unwrap();
        let mut stmt = c.prepare("SELECT id,username,role,created_at FROM users ORDER BY id").unwrap();
        let rows = stmt.query_map([], |r| Ok(UserInfo { id: r.get(0)?, username: r.get(1)?, role: r.get(2)?, created_at: r.get(3)? })).unwrap();
        rows.filter_map(|r| r.ok()).collect()
    }

    pub fn delete_user(&self, id: i64) -> bool {
        let c = self.lock().unwrap();
        c.execute("DELETE FROM users WHERE id=?1", params![id]).unwrap_or(0) > 0
    }

    // sessions
    pub fn create_session(&self, token_hash: &str, user_id: i64) {
        if let Ok(c) = self.lock() {
            let _ = c.execute("INSERT OR REPLACE INTO sessions(token_hash,user_id,created_at) VALUES(?1,?2,?3)",
                params![token_hash, user_id, now_rfc3339()]);
        }
    }
    pub fn user_for_token(&self, token_hash: &str) -> Option<UserInfo> {
        let c = self.lock().ok()?;
        let uid: i64 = c.query_row("SELECT user_id FROM sessions WHERE token_hash=?1", params![token_hash], |r| r.get(0)).ok()?;
        drop(c);
        self.get_user_by_id(uid)
    }
    pub fn delete_session(&self, token_hash: &str) {
        if let Ok(c) = self.lock() { let _ = c.execute("DELETE FROM sessions WHERE token_hash=?1", params![token_hash]); }
    }

    pub fn audit(&self, username: &str, action: &str, target: &str) {
        if let Ok(c) = self.lock() {
            let _ = c.execute("INSERT INTO audit_log(username,action,target,created_at) VALUES(?1,?2,?3,?4)",
                params![username, action, target, now_rfc3339()]);
        }
    }
    pub fn audit_log(&self, limit: i64) -> Vec<AuditEntry> {
        let c = self.lock().unwrap();
        let mut stmt = c.prepare("SELECT id,username,action,target,created_at FROM audit_log ORDER BY id DESC LIMIT ?1").unwrap();
        let rows = stmt.query_map(params![limit], |r| Ok(AuditEntry { id: r.get(0)?, username: r.get(1)?, action: r.get(2)?, target: r.get(3)?, created_at: r.get(4)? })).unwrap();
        rows.filter_map(|r| r.ok()).collect()
    }

    // metrics history
    pub fn insert_metric(&self, ts: i64, cpu: f32, mem_pct: f32, rx: u64, tx: u64) {
        if let Ok(c) = self.lock() {
            let _ = c.execute("INSERT INTO metrics_history(timestamp,cpu_pct,mem_pct,net_rx,net_tx) VALUES(?1,?2,?3,?4,?5)",
                params![ts, cpu, mem_pct, rx as i64, tx as i64]);
            // prune: older than 7 days
            let cutoff = ts - 7 * 24 * 3600;
            let _ = c.execute("DELETE FROM metrics_history WHERE timestamp < ?1", params![cutoff]);
        }
    }
    pub fn metrics_history(&self, since: i64) -> Vec<HistoryPoint> {
        let c = self.lock().unwrap();
        let mut stmt = c.prepare("SELECT timestamp,cpu_pct,mem_pct,net_rx,net_tx FROM metrics_history WHERE timestamp>=?1 ORDER BY timestamp ASC").unwrap();
        let rows = stmt.query_map(params![since], |r| Ok(HistoryPoint {
            timestamp: r.get(0)?, cpu_pct: r.get(1)?, mem_pct: r.get(2)?,
            net_rx: r.get::<_, i64>(3)? as u64, net_tx: r.get::<_, i64>(4)? as u64,
        })).unwrap();
        rows.filter_map(|r| r.ok()).collect()
    }
    // settings kv
    pub fn setting_get(&self, key: &str) -> Option<String> {
        let c = self.lock().ok()?;
        c.query_row("SELECT value FROM settings WHERE key=?1", params![key], |r| r.get(0)).ok()
    }
    pub fn setting_set(&self, key: &str, value: &str) {
        if let Ok(c) = self.lock() {
            let _ = c.execute("INSERT INTO settings(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value", params![key, value]);
        }
    }

    // bookmarks
    pub fn list_bookmarks(&self) -> Vec<Bookmark> {
        let c = self.lock().unwrap();
        let mut stmt = c.prepare("SELECT id,name,url,category,icon,check_enabled,status,latency_ms,uptime_24h FROM bookmarks ORDER BY category,name").unwrap();
        let rows = stmt.query_map([], |r| Ok(Bookmark {
            id: r.get(0)?, name: r.get(1)?, url: r.get(2)?, category: r.get(3)?, icon: r.get(4)?,
            check_enabled: r.get::<_, i64>(5)? != 0, status: r.get(6)?, latency_ms: r.get(7)?, uptime_24h: r.get(8)?,
        })).unwrap();
        rows.filter_map(|r| r.ok()).collect()
    }
    pub fn create_bookmark(&self, b: &Bookmark) -> anyhow::Result<Bookmark> {
        let c = self.lock()?;
        c.execute("INSERT INTO bookmarks(name,url,category,icon,check_enabled) VALUES(?1,?2,?3,?4,?5)",
            params![b.name, b.url, b.category, b.icon, b.check_enabled as i64])?;
        let mut out = b.clone(); out.id = c.last_insert_rowid();
        Ok(out)
    }
    pub fn update_bookmark(&self, b: &Bookmark) -> bool {
        if let Ok(c) = self.lock() {
            return c.execute("UPDATE bookmarks SET name=?1,url=?2,category=?3,icon=?4,check_enabled=?5 WHERE id=?6",
                params![b.name, b.url, b.category, b.icon, b.check_enabled as i64, b.id]).unwrap_or(0) > 0;
        }
        false
    }
    pub fn delete_bookmark(&self, id: i64) -> bool {
        if let Ok(c) = self.lock() { return c.execute("DELETE FROM bookmarks WHERE id=?1", params![id]).unwrap_or(0) > 0; }
        false
    }
    pub fn set_bookmark_status(&self, id: i64, status: &str, latency: Option<u32>) {
        if let Ok(c) = self.lock() {
            let uptime: Option<f32> = match status { "up" => Some(100.0), "down" => Some(0.0), _ => None };
            let _ = c.execute("UPDATE bookmarks SET status=?1,latency_ms=?2,uptime_24h=?3 WHERE id=?4",
                params![status, latency.map(|v| v as i64), uptime, id]);
        }
    }

    // alerts
    pub fn list_rules(&self) -> Vec<AlertRule> {
        let c = self.lock().unwrap();
        let mut stmt = c.prepare("SELECT id,name,metric,operator,threshold,duration_secs,severity,enabled,webhook_id,created_at FROM alert_rules ORDER BY id").unwrap();
        let rows = stmt.query_map([], |r| Ok(AlertRule { id: r.get(0)?, name: r.get(1)?, metric: r.get(2)?, operator: r.get(3)?, threshold: r.get(4)?, duration_secs: r.get(5)?, severity: r.get(6)?, enabled: r.get::<_, i64>(7)? != 0, webhook_id: r.get(8)?, created_at: r.get(9)? })).unwrap();
        rows.filter_map(|r| r.ok()).collect()
    }
    pub fn create_rule(&self, r: &AlertRule) -> anyhow::Result<AlertRule> {
        let c = self.lock()?;
        c.execute("INSERT INTO alert_rules(name,metric,operator,threshold,duration_secs,severity,enabled,webhook_id,created_at) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9)",
            params![r.name, r.metric, r.operator, r.threshold, r.duration_secs, r.severity, r.enabled as i64, r.webhook_id, r.created_at])?;
        let mut o = r.clone(); o.id = c.last_insert_rowid(); Ok(o)
    }
    pub fn delete_rule(&self, id: i64) -> bool {
        if let Ok(c) = self.lock() { return c.execute("DELETE FROM alert_rules WHERE id=?1", params![id]).unwrap_or(0) > 0; } false
    }
    pub fn list_events(&self, limit: i64) -> Vec<AlertEvent> {
        let c = self.lock().unwrap();
        let mut stmt = c.prepare("SELECT id,rule_id,name,message,value,created_at FROM alert_events ORDER BY id DESC LIMIT ?1").unwrap();
        let rows = stmt.query_map(params![limit], |r| Ok(AlertEvent { id: r.get(0)?, rule_id: r.get(1)?, name: r.get(2)?, message: r.get(3)?, value: r.get(4)?, created_at: r.get(5)? })).unwrap();
        rows.filter_map(|r| r.ok()).collect()
    }
    pub fn create_event(&self, rule_id: Option<i64>, name: &str, message: &str, value: Option<f64>) -> AlertEvent {
        let created = now_rfc3339();
        let c = self.lock().unwrap();
        let _ = c.execute("INSERT INTO alert_events(rule_id,name,message,value,created_at) VALUES(?1,?2,?3,?4,?5)",
            params![rule_id, name, message, value, created]);
        AlertEvent { id: c.last_insert_rowid(), rule_id, name: name.into(), message: message.into(), value, created_at: created }
    }
    pub fn list_webhooks(&self) -> Vec<WebhookConfig> {
        let c = self.lock().unwrap();
        let mut stmt = c.prepare("SELECT id,name,url,kind,enabled,created_at FROM webhooks ORDER BY id").unwrap();
        let rows = stmt.query_map([], |r| Ok(WebhookConfig { id: r.get(0)?, name: r.get(1)?, url: r.get(2)?, kind: r.get(3)?, enabled: r.get::<_, i64>(4)? != 0, created_at: r.get(5)? })).unwrap();
        rows.filter_map(|r| r.ok()).collect()
    }
    pub fn create_webhook(&self, name: &str, url: &str, kind: &str, enabled: bool) -> WebhookConfig {
        let created = now_rfc3339();
        let c = self.lock().unwrap();
        let _ = c.execute("INSERT INTO webhooks(name,url,kind,enabled,created_at) VALUES(?1,?2,?3,?4,?5)", params![name, url, kind, enabled as i64, created]);
        WebhookConfig { id: c.last_insert_rowid(), name: name.into(), url: url.into(), kind: kind.into(), enabled, created_at: created }
    }
    pub fn delete_webhook(&self, id: i64) -> bool {
        if let Ok(c) = self.lock() { return c.execute("DELETE FROM webhooks WHERE id=?1", params![id]).unwrap_or(0) > 0; } false
    }

    // update cache
    pub fn put_update(&self, u: &UpdateInfo) {
        if let Ok(c) = self.lock() {
            let _ = c.execute("INSERT INTO update_cache(runtime_id,container_id,image,local_digest,remote_digest,update_available,checked_at) VALUES(?1,?2,?3,?4,?5,?6,?7) \
                ON CONFLICT(runtime_id,container_id) DO UPDATE SET image=excluded.image,local_digest=excluded.local_digest,remote_digest=excluded.remote_digest,update_available=excluded.update_available,checked_at=excluded.checked_at",
                params![u.runtime_id, u.container_id, u.image, u.local_digest, u.remote_digest, u.update_available as i64, u.checked_at]);
        }
    }
    pub fn updates_for(&self, runtime_id: &str, container_id: &str) -> Option<(bool, Option<String>, Option<String>)> {
        let c = self.lock().ok()?;
        c.query_row("SELECT update_available,local_digest,remote_digest FROM update_cache WHERE runtime_id=?1 AND container_id=?2",
            params![runtime_id, container_id], |r| Ok((r.get::<_, i64>(0)? != 0, r.get(1)?, r.get(2)?))).ok()
    }
    pub fn list_updates(&self) -> Vec<UpdateInfo> {
        let c = self.lock().unwrap();
        let mut stmt = c.prepare("SELECT runtime_id,container_id,image,local_digest,remote_digest,update_available,checked_at FROM update_cache ORDER BY runtime_id,container_id").unwrap();
        let rows = stmt.query_map([], |r| Ok(UpdateInfo {
            runtime_id: r.get(0)?, container_id: r.get(1)?, name: String::new(), image: r.get(2)?, engine: String::new(),
            local_digest: r.get(3)?, remote_digest: r.get(4)?, update_available: r.get::<_, i64>(5)? != 0, checked_at: r.get(6)?,
        })).unwrap();
        rows.filter_map(|r| r.ok()).collect()
    }

    // file/folder color tags (adapted from rustyfiles rf-core/src/tags.rs concept)
    pub fn get_file_color(&self, path: &str) -> Option<String> {
        let c = self.lock().ok()?;
        c.query_row("SELECT color FROM file_colors WHERE path=?1", params![path], |r| r.get(0)).ok()
    }

    pub fn get_file_colors_in_dir(&self, dir: &str) -> std::collections::HashMap<String, String> {
        let mut out = std::collections::HashMap::new();
        let Ok(c) = self.lock() else { return out; };
        let prefix = if dir == "/" { "/".to_string() } else { format!("{}/", dir.trim_end_matches('/')) };
        let upper = format!("{prefix}\u{10ffff}");
        let Ok(mut stmt) = c.prepare("SELECT path, color FROM file_colors WHERE path >= ?1 AND path < ?2") else {
            return out;
        };
        let Ok(rows) = stmt.query_map(params![prefix, upper], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))) else {
            return out;
        };
        for row in rows.flatten() {
            let (p, col) = row;
            if let Some(rest) = p.strip_prefix(&prefix) {
                if !rest.is_empty() && !rest.contains('/') {
                    out.insert(p, col);
                }
            }
        }
        out
    }

    pub fn set_file_color(&self, path: &str, color: Option<&str>) -> anyhow::Result<()> {
        let c = self.lock()?;
        match color {
            Some(col) => {
                c.execute(
                    "INSERT INTO file_colors(path, color, updated_at) VALUES(?1, ?2, ?3) \
                     ON CONFLICT(path) DO UPDATE SET color=excluded.color, updated_at=excluded.updated_at",
                    params![path, col, now_rfc3339()],
                )?;
            }
            None => {
                c.execute("DELETE FROM file_colors WHERE path=?1", params![path])?;
            }
        }
        Ok(())
    }

    pub fn move_file_colors(&self, old_path: &str, new_path: &str) {
        let Ok(mut c) = self.lock() else { return; };
        let old_clean = if old_path == "/" { "/" } else { old_path.trim_end_matches('/') };
        let new_clean = if new_path == "/" { "/" } else { new_path.trim_end_matches('/') };
        if old_clean == new_clean { return; }
        let prefix = format!("{old_clean}/");
        let upper = format!("{prefix}\u{10ffff}");
        let mut updates: Vec<(String, String, String)> = Vec::new();
        if let Ok(mut stmt) = c.prepare("SELECT path, color FROM file_colors WHERE path=?1 OR (path >= ?2 AND path < ?3)") {
            if let Ok(rows) = stmt.query_map(params![old_clean, prefix, upper], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?))) {
                for row in rows.flatten() {
                    let (p, col) = row;
                    let target = if p == old_clean {
                        new_clean.to_string()
                    } else if let Some(rest) = p.strip_prefix(&prefix) {
                        format!("{new_clean}/{rest}")
                    } else {
                        continue;
                    };
                    updates.push((p, target, col));
                }
            }
        }
        if updates.is_empty() { return; }
        if let Ok(tx) = c.transaction() {
            let now = now_rfc3339();
            for (old_k, _, _) in &updates {
                let _ = tx.execute("DELETE FROM file_colors WHERE path=?1", params![old_k]);
            }
            for (_, new_k, col) in &updates {
                let _ = tx.execute(
                    "INSERT INTO file_colors(path, color, updated_at) VALUES(?1, ?2, ?3) \
                     ON CONFLICT(path) DO UPDATE SET color=excluded.color, updated_at=excluded.updated_at",
                    params![new_k, col, now],
                );
            }
            let _ = tx.commit();
        };
    }

    pub fn delete_file_colors(&self, path: &str) {
        let Ok(c) = self.lock() else { return; };
        let clean = if path == "/" { "/" } else { path.trim_end_matches('/') };
        let prefix = format!("{clean}/");
        let upper = format!("{prefix}\u{10ffff}");
        let _ = c.execute("DELETE FROM file_colors WHERE path=?1 OR (path >= ?2 AND path < ?3)", params![clean, prefix, upper]);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn migrations_create_schema_and_needs_setup() {
        let db = Db::open_in_memory().unwrap();
        assert!(db.needs_setup());
        let u = db.create_user("alice", "hash", "admin").unwrap();
        assert_eq!(u.username, "alice");
        assert!(!db.needs_setup());
        assert_eq!(db.count_users(), 1);
        db.create_session("tokhash", u.id);
        assert_eq!(db.user_for_token("tokhash").unwrap().username, "alice");
        db.audit("alice", "login", "");
        assert_eq!(db.audit_log(10).len(), 1);
    }
    #[test]
    fn bookmark_and_alert_roundtrip() {
        let db = Db::open_in_memory().unwrap();
        let b = Bookmark { id: 0, name: "x".into(), url: "http://x".into(), category: "c".into(), icon: "".into(), check_enabled: true, status: "unknown".into(), latency_ms: None, uptime_24h: None };
        let b = db.create_bookmark(&b).unwrap();
        assert!(b.id > 0);
        assert_eq!(db.list_bookmarks().len(), 1);
        let r = AlertRule { id: 0, name: "cpu".into(), metric: "cpu_pct".into(), operator: ">=".into(), threshold: 90.0, duration_secs: 60, severity: "warning".into(), enabled: true, webhook_id: None, created_at: now_rfc3339() };
        let created_r = db.create_rule(&r).unwrap();
        assert!(created_r.id > 0);
        assert_eq!(db.list_rules().len(), 1);
        let stored = &db.list_rules()[0];
        assert_eq!(stored.duration_secs, 60);
        assert_eq!(stored.severity, "warning");
        let w = db.create_webhook("wh", "https://discord.com/api/webhooks/1/x", "discord", true);
        assert_eq!(w.kind, "discord");
        assert!(w.enabled);
        let stored_w = &db.list_webhooks()[0];
        assert_eq!(stored_w.kind, "discord");
        assert!(stored_w.enabled);
    }
    #[test]
    fn file_colors_roundtrip_move_and_delete() {
        let db = Db::open_in_memory().unwrap();
        db.set_file_color("/home/alice/projects", Some("blue")).unwrap();
        db.set_file_color("/home/alice/projects/web", Some("green")).unwrap();
        db.set_file_color("/home/alice/other", Some("red")).unwrap();
        db.set_file_color("/home/alice/projects/web/deep", Some("amber")).unwrap();

        let direct = db.get_file_colors_in_dir("/home/alice");
        assert_eq!(direct.get("/home/alice/projects").map(|s| s.as_str()), Some("blue"));
        assert_eq!(direct.get("/home/alice/other").map(|s| s.as_str()), Some("red"));
        assert!(!direct.contains_key("/home/alice/projects/web"));

        db.move_file_colors("/home/alice/projects", "/home/alice/work");
        assert_eq!(db.get_file_color("/home/alice/projects"), None);
        assert_eq!(db.get_file_color("/home/alice/work").as_deref(), Some("blue"));
        assert_eq!(db.get_file_color("/home/alice/work/web").as_deref(), Some("green"));
        assert_eq!(db.get_file_color("/home/alice/work/web/deep").as_deref(), Some("amber"));

        db.delete_file_colors("/home/alice/work");
        assert_eq!(db.get_file_color("/home/alice/work"), None);
        assert_eq!(db.get_file_color("/home/alice/work/web"), None);
        assert_eq!(db.get_file_color("/home/alice/other").as_deref(), Some("red"));
    }
}
