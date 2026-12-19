use crate::collectors::system::Sampler;
use crate::config::Config;
use crate::db::Db;
use crate::models::SystemSnapshot;
use std::collections::HashMap;
use std::sync::Arc;
use tokio::sync::{broadcast, Mutex};

#[derive(Debug, Clone)]
pub struct InstallJob {
    pub lines: Vec<String>,
    pub done: bool,
    pub success: bool,
}

#[derive(Clone)]
pub struct AppState {
    pub db: Arc<Db>,
    pub config: Config,
    pub http: reqwest::Client,
    pub telemetry: broadcast::Sender<String>,
    pub current: Arc<std::sync::Mutex<Option<SystemSnapshot>>>,
    pub sampler: Arc<std::sync::Mutex<Sampler>>,
    pub jobs: Arc<Mutex<HashMap<String, InstallJob>>>,
    pub runtimes_cache: Arc<Mutex<Vec<crate::models::RuntimeInfo>>>,
    pub terminals: Arc<crate::terminal::TerminalManager>,
    pub settings_changed: Arc<tokio::sync::Notify>,
    /// True while a DSD self-update download/replace is in flight.
    pub updating: Arc<std::sync::atomic::AtomicBool>,
}

impl AppState {
    pub fn new(db: Arc<Db>, config: Config) -> Self {
        let http = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(15))
            .user_agent(format!("DSD/{}", env!("CARGO_PKG_VERSION")))
            .build()
            .unwrap_or_default();
        let (tx, _) = broadcast::channel(256);
        Self {
            db, config, http, telemetry: tx,
            current: Arc::new(std::sync::Mutex::new(None)),
            sampler: Arc::new(std::sync::Mutex::new(Sampler::new())),
            jobs: Arc::new(Mutex::new(HashMap::new())),
            runtimes_cache: Arc::new(Mutex::new(Vec::new())),
            terminals: Arc::new(crate::terminal::TerminalManager::new()),
            settings_changed: Arc::new(tokio::sync::Notify::new()),
            updating: Arc::new(std::sync::atomic::AtomicBool::new(false)),
        }
    }

    /// Resolve the authenticated user for a request.
    /// - Session cookie `dsd_session`
    /// - Optional `Tailscale-User-Login` header passthrough (find-or-create admin)
    /// - Before first setup, everything is open (setup flow needs it).
    pub fn authenticate(&self, headers: &axum::http::HeaderMap) -> Option<crate::models::UserInfo> {
        if self.config.tailscale_auth {
            if let Some(login) = headers.get("tailscale-user-login").or_else(|| headers.get("Tailscale-User-Login")) {
                if let Ok(login) = login.to_str() {
                    if !login.trim().is_empty() && !self.db.needs_setup() {
                        let username = crate::auth::sanitize_username(login.trim());
                        if let Some((user, _)) = self.db.get_user_by_name(&username) {
                            return Some(user);
                        }
                        if let Ok(hash) = crate::auth::hash_password(&uuid::Uuid::new_v4().to_string()) {
                            if let Ok(u) = self.db.create_user(&username, &hash, "admin") {
                                self.db.audit(&username, "tailscale-auth-create", "");
                                return Some(u);
                            }
                        }
                    }
                }
            }
        }
        if let Some(tok) = crate::auth::parse_cookie(headers, "dsd_session") {
            if let Some(u) = self.db.user_for_token(&crate::auth::token_hash(&tok)) {
                return Some(u);
            }
        }
        None
    }

    pub fn require(&self, headers: &axum::http::HeaderMap, min_role: &str) -> Result<Option<crate::models::UserInfo>, crate::auth::ApiErr> {
        if self.db.needs_setup() {
            // Pre-setup bootstrap window: allow everything so the first-run
            // wizard (and health probes) work before an admin exists.
            return Ok(self.authenticate(headers));
        }
        match self.authenticate(headers) {
            Some(u) => {
                if !crate::auth::role_ok(&u, min_role) { return Err(crate::auth::ApiErr::forbidden()); }
                Ok(Some(u))
            }
            None => Err(crate::auth::ApiErr::unauth()),
        }
    }
}
