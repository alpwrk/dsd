use crate::models::*;
use rusqlite::{params, Connection};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, Ordering};
use std::sync::Mutex;

const AUTH_MODE_ALWAYS: u8 = 0;
const AUTH_MODE_ONCE_PER_DEVICE: u8 = 1;
const AUTH_MODE_DISABLED: u8 = 2;
const METRIC_PRUNE_EVERY: u64 = 60;

fn encode_auth_mode(s: &str) -> u8 {
    match s {
        "once_per_device" => AUTH_MODE_ONCE_PER_DEVICE,
        "disabled" => AUTH_MODE_DISABLED,
        _ => AUTH_MODE_ALWAYS,
    }
}

fn decode_auth_mode(v: u8) -> &'static str {
    match v {
        AUTH_MODE_ONCE_PER_DEVICE => "once_per_device",
        AUTH_MODE_DISABLED => "disabled",
        _ => "always",
    }
}

pub struct Db {
    pub conn: Mutex<Connection>,
    auth_mode_cache: AtomicU8,
    has_users: AtomicBool,
    metric_inserts_since_prune: AtomicU64,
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
    fn from_conn(conn: Connection) -> Self {
        let auth_mode = conn
            .query_row("SELECT value FROM settings WHERE key='auth_mode'", [], |r| r.get::<_, String>(0))
            .map(|s| encode_auth_mode(&s))
            .unwrap_or(AUTH_MODE_ALWAYS);
        let has_users: bool = conn
            .query_row("SELECT EXISTS(SELECT 1 FROM users)", [], |r| r.get::<_, i64>(0))
            .map(|v| v != 0)
            .unwrap_or(false);
        Self {
            conn: Mutex::new(conn),
            auth_mode_cache: AtomicU8::new(auth_mode),
            has_users: AtomicBool::new(has_users),
            metric_inserts_since_prune: AtomicU64::new(0),
        }
    }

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
        Ok(Self::from_conn(conn))
    }

    #[cfg(test)]
    pub fn open_in_memory() -> anyhow::Result<Self> {
        let conn = Connection::open_in_memory()?;
        conn.execute_batch(SCHEMA)?;
        migrate(&conn);
        Ok(Self::from_conn(conn))
    }

    fn lock(&self) -> anyhow::Result<std::sync::MutexGuard<'_, Connection>> {
        Ok(self.conn.lock().map_err(|e| anyhow::anyhow!("db lock poisoned: {e}"))?)
    }

    pub fn auth_mode_cached(&self) -> &'static str {
        decode_auth_mode(self.auth_mode_cache.load(Ordering::Acquire))
    }

    pub fn needs_setup(&self) -> bool {
        !self.has_users.load(Ordering::Acquire)
    }

    #[cfg(test)]
    pub fn count_users(&self) -> i64 {
        let c = self.lock().unwrap();
        c.query_row("SELECT COUNT(*) FROM users", [], |r| r.get::<_, i64>(0)).unwrap_or(0)
    }

    pub fn create_user(&self, username: &str, hash: &str, role: &str) -> anyhow::Result<UserInfo> {
        let c = self.lock()?;
        let created = now_rfc3339();
        let mut stmt = c.prepare_cached("INSERT INTO users(username,password_hash,role,created_at) VALUES(?1,?2,?3,?4)")?;
        stmt.execute(params![username, hash, role, created])?;
        let id = c.last_insert_rowid();
        self.has_users.store(true, Ordering::Release);
        Ok(UserInfo { id, username: username.into(), role: role.into(), created_at: created })
    }

    pub fn get_user_by_name(&self, username: &str) -> Option<(UserInfo, String)> {
        let c = self.lock().ok()?;
        let mut stmt = c.prepare_cached("SELECT id,username,password_hash,role,created_at FROM users WHERE username=?1").ok()?;
        let row = stmt.query_row(params![username], |r| {
            Ok((UserInfo { id: r.get(0)?, username: r.get(1)?, role: r.get(3)?, created_at: r.get(4)? }, r.get::<_, String>(2)?))
        }).ok()?;
        Some(row)
    }

    #[allow(dead_code)]
    pub fn get_user_by_id(&self, id: i64) -> Option<UserInfo> {
        let c = self.lock().ok()?;
        let mut stmt = c.prepare_cached("SELECT id,username,role,created_at FROM users WHERE id=?1").ok()?;
        stmt.query_row(params![id], |r| Ok(UserInfo { id: r.get(0)?, username: r.get(1)?, role: r.get(2)?, created_at: r.get(3)? })).ok()
    }

    pub fn list_users(&self) -> Vec<UserInfo> {
        let c = self.lock().unwrap();
        let mut stmt = c.prepare_cached("SELECT id,username,role,created_at FROM users ORDER BY id").unwrap();
        let rows = stmt.query_map([], |r| Ok(UserInfo { id: r.get(0)?, username: r.get(1)?, role: r.get(2)?, created_at: r.get(3)? })).unwrap();
        rows.filter_map(|r| r.ok()).collect()
    }

    pub fn delete_user(&self, id: i64) -> bool {
        let c = self.lock().unwrap();
        let deleted = c.prepare_cached("DELETE FROM users WHERE id=?1")
            .and_then(|mut stmt| stmt.execute(params![id]))
            .unwrap_or(0) > 0;
        if deleted {
            let exists = c.query_row("SELECT EXISTS(SELECT 1 FROM users)", [], |r| r.get::<_, i64>(0))
                .map(|v| v != 0)
                .unwrap_or(false);
            self.has_users.store(exists, Ordering::Release);
        }
        deleted
    }

    // sessions
    pub fn create_session(&self, token_hash: &str, user_id: i64) {
        if let Ok(c) = self.lock() {
            if let Ok(mut stmt) = c.prepare_cached("INSERT OR REPLACE INTO sessions(token_hash,user_id,created_at) VALUES(?1,?2,?3)") {
                let _ = stmt.execute(params![token_hash, user_id, now_rfc3339()]);
            }
        }
    }
    pub fn user_for_token(&self, token_hash: &str) -> Option<UserInfo> {
        let c = self.lock().ok()?;
        let mut stmt = c.prepare_cached(
            "SELECT u.id,u.username,u.role,u.created_at FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?1"
        ).ok()?;
        stmt.query_row(params![token_hash], |r| {
            Ok(UserInfo { id: r.get(0)?, username: r.get(1)?, role: r.get(2)?, created_at: r.get(3)? })
        }).ok()
    }
    pub fn delete_session(&self, token_hash: &str) {
        if let Ok(c) = self.lock() {
            if let Ok(mut stmt) = c.prepare_cached("DELETE FROM sessions WHERE token_hash=?1") {
                let _ = stmt.execute(params![token_hash]);
            }
        }
    }

    pub fn audit(&self, username: &str, action: &str, target: &str) {
        if let Ok(c) = self.lock() {
            if let Ok(mut stmt) = c.prepare_cached("INSERT INTO audit_log(username,action,target,created_at) VALUES(?1,?2,?3,?4)") {
                let _ = stmt.execute(params![username, action, target, now_rfc3339()]);
            }
        }
    }
    pub fn audit_log(&self, limit: i64) -> Vec<AuditEntry> {
        let c = self.lock().unwrap();
        let mut stmt = c.prepare_cached("SELECT id,username,action,target,created_at FROM audit_log ORDER BY id DESC LIMIT ?1").unwrap();
        let rows = stmt.query_map(params![limit], |r| Ok(AuditEntry { id: r.get(0)?, username: r.get(1)?, action: r.get(2)?, target: r.get(3)?, created_at: r.get(4)? })).unwrap();
        rows.filter_map(|r| r.ok()).collect()
    }

    // metrics history
    pub fn insert_metric(&self, ts: i64, cpu: f32, mem_pct: f32, rx: u64, tx: u64) {
        if let Ok(c) = self.lock() {
            if let Ok(mut stmt) = c.prepare_cached("INSERT INTO metrics_history(timestamp,cpu_pct,mem_pct,net_rx,net_tx) VALUES(?1,?2,?3,?4,?5)") {
                let _ = stmt.execute(params![ts, cpu, mem_pct, rx as i64, tx as i64]);
            }
            // Prune rows older than 7 days periodically (~every 2 minutes at 2s sampling)
            if self.metric_inserts_since_prune.fetch_add(1, Ordering::Relaxed) % METRIC_PRUNE_EVERY == 0 {
                let cutoff = ts - 7 * 24 * 3600;
                if let Ok(mut stmt) = c.prepare_cached("DELETE FROM metrics_history WHERE timestamp < ?1") {
                    let _ = stmt.execute(params![cutoff]);
                }
            }
        }
    }
    #[allow(dead_code)]
    pub fn metrics_history(&self, since: i64) -> Vec<HistoryPoint> {
        self.metrics_history_downsampled(since, usize::MAX)
    }
    pub fn metrics_history_downsampled(&self, since: i64, max_points: usize) -> Vec<HistoryPoint> {
        let c = self.lock().unwrap();
        let count: usize = c.prepare_cached("SELECT COUNT(*) FROM metrics_history WHERE timestamp>=?1")
            .and_then(|mut s| s.query_row(params![since], |r| r.get::<_, i64>(0)))
            .unwrap_or(0)
            .max(0) as usize;
        if count == 0 {
            return Vec::new();
        }
        let step = if max_points > 0 && count > max_points {
            (count / max_points).max(1)
        } else {
            1
        };
        let cap = (count / step) + 1;
        let mut out = Vec::with_capacity(cap.min(max_points.saturating_add(1024)));
        let mut stmt = c.prepare_cached(
            "SELECT timestamp,cpu_pct,mem_pct,net_rx,net_tx FROM metrics_history WHERE timestamp>=?1 ORDER BY timestamp ASC"
        ).unwrap();
        let mut rows = stmt.query(params![since]).unwrap();
        let mut idx = 0usize;
        while let Ok(Some(r)) = rows.next() {
            if step == 1 || idx % step == 0 {
                if let (Ok(timestamp), Ok(cpu_pct), Ok(mem_pct), Ok(net_rx), Ok(net_tx)) = (
                    r.get::<_, i64>(0),
                    r.get::<_, f32>(1),
                    r.get::<_, f32>(2),
                    r.get::<_, i64>(3),
                    r.get::<_, i64>(4),
                ) {
                    out.push(HistoryPoint {
                        timestamp,
                        cpu_pct,
                        mem_pct,
                        net_rx: net_rx as u64,
                        net_tx: net_tx as u64,
                    });
                }
            }
            idx += 1;
        }
        out
    }
    // settings kv
    pub fn setting_get(&self, key: &str) -> Option<String> {
        let c = self.lock().ok()?;
        let mut stmt = c.prepare_cached("SELECT value FROM settings WHERE key=?1").ok()?;
        stmt.query_row(params![key], |r| r.get(0)).ok()
    }
    pub fn setting_set(&self, key: &str, value: &str) {
        if let Ok(c) = self.lock() {
            if let Ok(mut stmt) = c.prepare_cached("INSERT INTO settings(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value") {
                if stmt.execute(params![key, value]).is_ok() && key == "auth_mode" {
                    self.auth_mode_cache.store(encode_auth_mode(value), Ordering::Release);
                }
            }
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
        let mut stmt = c.prepare_cached("SELECT id,name,metric,operator,threshold,duration_secs,severity,enabled,webhook_id,created_at FROM alert_rules ORDER BY id").unwrap();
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
        let mut stmt = c.prepare_cached("SELECT id,rule_id,name,message,value,created_at FROM alert_events ORDER BY id DESC LIMIT ?1").unwrap();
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
        let mut stmt = c.prepare_cached("SELECT id,name,url,kind,enabled,created_at FROM webhooks ORDER BY id").unwrap();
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
    #[allow(dead_code)]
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
}
