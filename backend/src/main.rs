mod auth;
mod collectors;
mod compose;
mod config;
mod db;
mod files;
mod handlers;
mod models;
mod self_update;
mod state;
mod terminal;
mod util;
mod ws;

use axum::{
    extract::State,
    http::{header, StatusCode, Uri},
    response::{IntoResponse, Response},
    routing::{delete, get, post, put},
    Router,
};
use rust_embed::RustEmbed;
use state::AppState;
use tower_http::cors::{Any, CorsLayer};

#[derive(RustEmbed)]
#[folder = "frontend/dist"]
struct FrontendAssets;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

fn mime_for(path: &str) -> &'static str {
    if path.ends_with(".html") { "text/html; charset=utf-8" }
    else if path.ends_with(".js") || path.ends_with(".mjs") { "text/javascript; charset=utf-8" }
    else if path.ends_with(".css") { "text/css; charset=utf-8" }
    else if path.ends_with(".json") { "application/json" }
    else if path.ends_with(".svg") { "image/svg+xml" }
    else if path.ends_with(".png") { "image/png" }
    else if path.ends_with(".jpg") || path.ends_with(".jpeg") { "image/jpeg" }
    else if path.ends_with(".webp") { "image/webp" }
    else if path.ends_with(".ico") { "image/x-icon" }
    else if path.ends_with(".woff2") { "font/woff2" }
    else if path.ends_with(".woff") { "font/woff" }
    else if path.ends_with(".txt") { "text/plain; charset=utf-8" }
    else { "application/octet-stream" }
}

const FALLBACK_HTML: &str = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">\
<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\
<title>DSD — Dank Server Dashboard</title>\
<style>body{font-family:'SF Mono',SFMono-Regular,ui-monospace,'JetBrains Mono',Menlo,Consolas,monospace;background:#0a0a0a;color:#ffffff;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}main{max-width:560px;text-align:center;padding:2rem}code{background:#111111;border:1px solid rgba(255,255,255,0.12);padding:.15em .4em;border-radius:0}</style>\
</head><body><main><h1>DSD</h1><p>Backend is running, but the frontend bundle was not found in <code>frontend/dist</code>.</p>\
<p>Build the frontend (<code>npm run build</code> in <code>frontend/</code>) or use <code>--dev</code> mode, then restart DSD. The API is live at <code>/api/health</code>.</p></main></body></html>";

async fn serve_index(state: &AppState) -> Response {
    // 1) On-disk dist (freshest in dev / after a rebuild without recompiling)
    let disk_index = state.config.frontend_dist().join("index.html");
    if let Ok(bytes) = tokio::fs::read(&disk_index).await {
        let mut resp = bytes.into_response();
        resp.headers_mut().insert(header::CONTENT_TYPE, "text/html; charset=utf-8".parse().unwrap());
        return resp;
    }
    // 2) Embedded assets
    if let Some(f) = FrontendAssets::get("index.html") {
        let mut h = axum::http::HeaderMap::new();
        h.insert(header::CONTENT_TYPE, "text/html; charset=utf-8".parse().unwrap());
        return (h, f.data.into_owned()).into_response();
    }
    // 3) Clean fallback (embedded placeholder also covers this, belt & braces)
    let mut resp = FALLBACK_HTML.as_bytes().to_vec().into_response();
    resp.headers_mut().insert(header::CONTENT_TYPE, "text/html; charset=utf-8".parse().unwrap());
    resp
}

async fn spa_fallback(State(state): State<AppState>, uri: Uri) -> Response {
    let path = uri.path().trim_start_matches('/');
    if path.starts_with("api/") || path == "api" {
        return (StatusCode::NOT_FOUND, axum::Json(serde_json::json!({ "error": "not found" }))).into_response();
    }
    if path.is_empty() {
        return serve_index(&state).await;
    }
    // Reject traversal
    if path.split('/').any(|seg| seg == "..") {
        return (StatusCode::BAD_REQUEST, axum::Json(serde_json::json!({ "error": "bad path" }))).into_response();
    }
    // Disk first
    let disk_path = state.config.frontend_dist().join(path);
    if disk_path.is_file() {
        if let Ok(bytes) = tokio::fs::read(&disk_path).await {
            let mut h = axum::http::HeaderMap::new();
            h.insert(header::CONTENT_TYPE, mime_for(path).parse().unwrap());
            return (h, bytes).into_response();
        }
    }
    // Embedded
    if let Some(f) = FrontendAssets::get(path) {
        let mut h = axum::http::HeaderMap::new();
        h.insert(header::CONTENT_TYPE, mime_for(path).parse().unwrap());
        return (h, f.data.into_owned()).into_response();
    }
    // SPA fallback: client-side routes get index.html
    if !path.contains('.') {
        return serve_index(&state).await;
    }
    (StatusCode::NOT_FOUND, "not found").into_response()
}

async fn root(State(state): State<AppState>) -> Response {
    serve_index(&state).await
}

fn build_router(state: AppState) -> Router {
    let cors = if state.config.dev {
        CorsLayer::new().allow_origin(Any).allow_methods(Any).allow_headers(Any).allow_credentials(true)
    } else {
        CorsLayer::new().allow_origin(Any).allow_methods(Any).allow_headers(Any)
    };

    Router::new()
        // Health & auth
        .route("/api/health", get(handlers::health))
        .route("/api/auth/setup", post(handlers::setup))
        .route("/api/auth/login", post(handlers::login))
        .route("/api/auth/logout", post(handlers::logout))
        .route("/api/auth/me", get(handlers::me))
        // Metrics
        .route("/api/metrics/current", get(handlers::metrics_current))
        .route("/api/metrics/history", get(handlers::metrics_history))
        .route("/api/ws/telemetry", get(ws::ws_telemetry))
        // Containers & runtimes
        .route("/api/runtimes", get(handlers::runtimes))
        .route("/api/containers", get(handlers::containers))
        .route("/api/containers/stats", get(handlers::containers_stats))
        .route("/api/containers/bulk", post(handlers::containers_bulk))
        .route("/api/containers/{runtime_id}/{id}/inspect", get(handlers::container_inspect))
        .route("/api/containers/{runtime_id}/{id}/stats", get(handlers::container_stats))
        .route("/api/containers/{runtime_id}/{id}/top", get(handlers::container_top))
        .route("/api/containers/{runtime_id}/{id}/logs", get(handlers::container_logs))
        .route("/api/containers/{runtime_id}/{id}/rename", post(handlers::container_rename))
        .route("/api/containers/{runtime_id}/{id}/recreate", post(handlers::container_recreate))
        .route("/api/containers/{runtime_id}/{id}/pull", post(handlers::container_pull))
        .route("/api/containers/{runtime_id}/{id}/update", post(handlers::container_update_resources))
        .route("/api/containers/{runtime_id}/{id}/{action}", post(handlers::container_action))
        .route("/api/ws/containers/events", get(ws::ws_container_events))
        .route("/api/ws/containers/{runtime_id}/{id}/logs", get(ws::ws_container_logs))
        .nest("/api/containers/{runtime_id}/{id}/files", files::container::routes())
        // Images, Volumes, Networks, System DF & Prune
        .route("/api/images", get(handlers::images_list))
        .route("/api/images/pull", post(handlers::images_pull))
        .route("/api/images/prune", post(handlers::images_prune))
        .route("/api/images/{runtime_id}/{id}", delete(handlers::image_delete))
        .route("/api/volumes", get(handlers::volumes_list).post(handlers::volume_create))
        .route("/api/volumes/prune", post(handlers::volumes_prune))
        .route("/api/volumes/{runtime_id}/{name}", delete(handlers::volume_delete))
        .route("/api/networks", get(handlers::networks_list).post(handlers::network_create))
        .route("/api/networks/prune", post(handlers::networks_prune))
        .route("/api/networks/{runtime_id}/{id}", delete(handlers::network_delete))
        .route("/api/system/df", get(handlers::system_df))
        .route("/api/system/prune", post(handlers::system_prune))
        // Podman pods
        .route("/api/pods", get(handlers::pods_list).post(handlers::pod_create))
        .route("/api/pods/{runtime_id}/{name}", put(handlers::pod_update))
        .route("/api/pods/{runtime_id}/{name}/{action}", post(handlers::pod_action))
        // DSD self-update & system power (admin only)
        .route("/api/self-update/status", get(handlers::self_update_status))
        .route("/api/self-update/check", post(handlers::self_update_check))
        .route("/api/self-update/skip", post(handlers::self_update_skip))
        .route("/api/self-update/apply", post(handlers::self_update_apply))
        .route("/api/system/reboot", post(handlers::system_reboot))
        .route("/api/system/poweroff", post(handlers::system_poweroff))
        .route("/api/system/restart-dsd", post(handlers::system_restart_dsd))
        .route("/api/system/hardware", get(handlers::system_hardware))
        // Stacks
        .route("/api/stacks", get(handlers::stacks).post(handlers::create_stack))
        .route("/api/stacks/{name}", put(handlers::update_stack).delete(handlers::delete_stack))
        .route("/api/stacks/{name}/env", get(handlers::stack_env_get).put(handlers::stack_env_put))
        .route("/api/stacks/{name}/{action}", post(handlers::stack_action))
        // Docker Hub & updates
        .route("/api/appstore/catalog", get(handlers::appstore_catalog))
        .route("/api/appstore/search", get(handlers::appstore_search))
        .route("/api/appstore/repo", get(handlers::appstore_repo))
        .route("/api/appstore/tags", get(handlers::appstore_tags))
        .route("/api/appstore/inspect", get(handlers::appstore_inspect))
        .route("/api/appstore/github", get(handlers::appstore_github))
        .route("/api/appstore/deploy", post(handlers::appstore_deploy))
        .route("/api/appstore/deploy/start", post(handlers::appstore_deploy_start))
        .route("/api/ws/deploy/{job_id}", get(ws::ws_deploy))
        .route("/api/updates", get(handlers::updates))
        .route("/api/updates/check", post(handlers::updates_check))
        .route("/api/updates/apply", post(handlers::updates_apply))
        .route("/api/updates/host/status", get(handlers::host_upgrade_status))
        .route("/api/updates/host/apply", post(handlers::host_upgrade_apply))
        // Tailscale
        .route("/api/tailscale/status", get(handlers::tailscale_status))
        .route("/api/tailscale/install", post(handlers::tailscale_install))
        .route("/api/ws/tailscale/install/{job_id}", get(ws::ws_tailscale_install))
        .route("/api/tailscale/login", post(handlers::tailscale_login))
        .route("/api/tailscale/serve", post(handlers::tailscale_serve))
        // Users
        .route("/api/users/host", get(handlers::host_users_list).post(handlers::host_user_create))
        .route("/api/users/host/shells", get(handlers::host_shells))
        .route("/api/users/host/shells/install", post(handlers::host_shell_install))
        .route("/api/users/host/{username}/delete", post(handlers::host_user_delete))
        .route("/api/users/host/{username}/linger", post(handlers::host_user_linger))
        .route("/api/users/host/{username}/services", get(handlers::host_user_services))
        .route("/api/users/dsd", get(handlers::dsd_users).post(handlers::dsd_user_create))
        .route("/api/users/dsd/{id}", delete(handlers::dsd_user_delete))
        // Bookmarks
        .route("/api/bookmarks", get(handlers::bookmarks_list).post(handlers::bookmark_create))
        .route("/api/bookmarks/{id}", put(handlers::bookmark_update).delete(handlers::bookmark_delete))
        // Systemd
        .route("/api/systemd/units", get(handlers::systemd_units))
        .route("/api/systemd/units/{name}/{action}", post(handlers::systemd_action))
        .route("/api/systemd/units/{name}/logs", get(handlers::systemd_logs))
        // Proxmox
        .route("/api/proxmox/status", get(handlers::proxmox_status))
        .route("/api/proxmox/config", post(handlers::proxmox_config_post))
        .route("/api/proxmox/guests/{node}/{kind}/{vmid}/{action}", post(handlers::proxmox_guest_action))
        // Alerts
        .route("/api/alerts", get(handlers::alerts_get))
        .route("/api/alerts/rules", post(handlers::alert_rule_create))
        .route("/api/alerts/rules/{id}", delete(handlers::alert_rule_delete))
        .route("/api/alerts/webhooks", post(handlers::webhook_create))
        .route("/api/alerts/webhooks/{id}", delete(handlers::webhook_delete))
        // Settings
        .route("/api/settings", get(handlers::settings_get).put(handlers::settings_put))
        // Terminal
        .route("/api/terminals", get(handlers::terminals_list))
        .route("/api/terminals/{id}", delete(handlers::terminal_delete))
        .route("/api/ws/terminal", get(ws::ws_terminal))
        // File manager (persistent per account)
        .route("/api/files/accounts", get(files::accounts))
        .route("/api/files/list", get(files::list))
        .route("/api/files/preview", get(files::preview))
        .route("/api/files/raw", get(files::raw))
        .route("/api/files/upload", post(files::upload))
        .route("/api/files/upload/init", post(files::upload_init))
        .route("/api/files/upload/part", put(files::upload_part))
        .route("/api/files/upload/complete", post(files::upload_complete))
        .route("/api/files/upload/{id}", delete(files::upload_abort))
        .route("/api/files/mkdir", post(files::mkdir))
        .route("/api/files/rename", post(files::rename))
        .route("/api/files/move", post(files::move_items))
        .route("/api/files/copy", post(files::copy_items))
        .route("/api/files/delete", post(files::delete_items))
        .route("/api/files/state", get(files::get_state).put(files::put_state))
        // SPA / static
        .route("/", get(root))
        .fallback(spa_fallback)
        .layer(cors)
        .with_state(state)
}

#[tokio::main]
async fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()))
        .init();

    let cfg = config::Config::from_env_and_args();
    let db = std::sync::Arc::new(db::Db::open(&cfg.db_path).expect("failed to open database"));
    let state = AppState::new(db, cfg.clone());

    let _ = std::fs::create_dir_all(&cfg.stacks_dir);
    // Prime runtime cache + current snapshot in background (non-blocking start)
    {
        let s = state.clone();
        tokio::spawn(async move {
            let _ = collectors::containers::discover_runtimes(&s).await;
        });
    }
    tokio::spawn(collectors::system::run_sampler(state.clone()));
    tokio::spawn(collectors::containers::run_events_watcher(state.clone()));
    tokio::spawn(handlers::run_bookmark_prober(state.clone()));
    tokio::spawn(collectors::updates::run_update_scheduler(state.clone()));
    tokio::spawn(terminal::run_terminal_reaper(state.clone()));

    let app = build_router(state);
    let addr = format!("{}:{}", cfg.host, cfg.port);
    let listener = tokio::net::TcpListener::bind(&addr).await.expect("bind failed");
    tracing::info!(version = VERSION, addr = %addr, dev = cfg.dev, "DSD listening");
    axum::serve(listener, app).await.expect("server error");
}

#[cfg(test)]
mod tests {
    mod container_files;
    mod containers_e2e;
    use super::*;
    use axum::body::Body;
    use axum::http::{Request, StatusCode as HttpStatus};
    use std::sync::Arc;
    use tower::ServiceExt;

    #[tokio::test]
    async fn health_endpoint_shape() {
        let db = Arc::new(crate::db::Db::open_in_memory().unwrap());
        let state = AppState::new(db, crate::config::Config::default());
        let app = build_router(state);
        let resp = app.oneshot(Request::builder().uri("/api/health").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(resp.status(), HttpStatus::OK);
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let v: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(v["status"], "ok");
        assert_eq!(v["version"], env!("CARGO_PKG_VERSION"));
        assert!(!v["needs_setup"].as_bool().unwrap());
        assert!(v["hostname"].as_str().unwrap().len() > 0);
    }

    #[tokio::test]
    async fn password_only_login_and_auth_modes() {
        let (app, state) = fresh_app();
        state.set_test_sudo_password(Some("hostsecret".into()));

        // Default auth_mode is "always".
        let (st, _h, v) = call(&app, "GET", "/api/auth/me", None, None).await;
        assert_eq!(st, HttpStatus::OK);
        assert_eq!(v["auth_mode"], "always");
        assert!(v["user"].is_null());

        // Wrong password -> 401.
        let (st, _h, _v) = call(&app, "POST", "/api/auth/login", None,
            Some(serde_json::json!({ "password": "wrong" }))).await;
        assert_eq!(st, HttpStatus::UNAUTHORIZED);

        // Correct host password (no username) -> 200 with session cookie (no Max-Age).
        let (st, h, v) = call(&app, "POST", "/api/auth/login", None,
            Some(serde_json::json!({ "password": "hostsecret" }))).await;
        assert_eq!(st, HttpStatus::OK);
        assert_eq!(v["auth_mode"], "always");
        let sc = h.get(axum::http::header::SET_COOKIE).unwrap().to_str().unwrap();
        assert!(!sc.contains("Max-Age="), "always mode must use session cookie: {sc}");
        let cookie = cookie_of(&h);

        // Switch to once_per_device -> persistent cookie with Max-Age.
        let (st, _h, v) = call(&app, "PUT", "/api/settings", Some(&cookie),
            Some(serde_json::json!({ "auth_mode": "once_per_device" }))).await;
        assert_eq!(st, HttpStatus::OK);
        assert_eq!(v["auth_mode"], "once_per_device");
        let (st, h2, _v) = call(&app, "POST", "/api/auth/login", None,
            Some(serde_json::json!({ "password": "hostsecret" }))).await;
        assert_eq!(st, HttpStatus::OK);
        let sc2 = h2.get(axum::http::header::SET_COOKIE).unwrap().to_str().unwrap();
        assert!(sc2.contains("Max-Age="), "once_per_device must use persistent cookie: {sc2}");

        // Switch to disabled -> /api/auth/me authenticates without any cookie.
        let (st, _h, v) = call(&app, "PUT", "/api/settings", Some(&cookie),
            Some(serde_json::json!({ "auth_mode": "disabled" }))).await;
        assert_eq!(st, HttpStatus::OK);
        assert_eq!(v["auth_mode"], "disabled");
        let (st, _h, v) = call(&app, "GET", "/api/auth/me", None, None).await;
        assert_eq!(st, HttpStatus::OK);
        assert_eq!(v["auth_mode"], "disabled");
        assert!(!v["user"].is_null());
    }

    #[tokio::test]
    async fn auth_setup_login_me_flow() {
        let db = Arc::new(crate::db::Db::open_in_memory().unwrap());
        let state = AppState::new(db, crate::config::Config::default());
        let app = build_router(state.clone());
        // setup
        let body = serde_json::json!({ "username": "admin", "password": "secret123" }).to_string();
        let resp = app.clone().oneshot(
            Request::builder().method("POST").uri("/api/auth/setup")
                .header("content-type", "application/json")
                .body(Body::from(body)).unwrap()).await.unwrap();
        assert_eq!(resp.status(), HttpStatus::OK);
        let cookie = resp.headers().get("set-cookie").unwrap().to_str().unwrap().to_string();
        assert!(cookie.starts_with("dsd_session="));
        assert!(cookie.contains("HttpOnly"));
        // me with cookie
        let resp = app.clone().oneshot(
            Request::builder().uri("/api/auth/me").header("cookie", cookie.split(';').next().unwrap())
                .body(Body::empty()).unwrap()).await.unwrap();
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let v: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(v["user"]["username"], "admin");
        assert_eq!(v["user"]["role"], "admin");
        assert_eq!(v["needs_setup"], false);
        // me without cookie -> null user
        let resp = app.oneshot(Request::builder().uri("/api/auth/me").body(Body::empty()).unwrap()).await.unwrap();
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let v: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert!(v["user"].is_null());
    }

    #[tokio::test]
    async fn unknown_api_404_and_spa_fallback() {
        let db = Arc::new(crate::db::Db::open_in_memory().unwrap());
        let state = AppState::new(db, crate::config::Config::default());
        let app = build_router(state);
        let resp = app.clone().oneshot(Request::builder().uri("/api/nope").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(resp.status(), HttpStatus::NOT_FOUND);
        let resp = app.oneshot(Request::builder().uri("/some/client/route").body(Body::empty()).unwrap()).await.unwrap();
        assert_eq!(resp.status(), HttpStatus::OK);
        let ct = resp.headers().get("content-type").unwrap().to_str().unwrap().to_string();
        assert!(ct.contains("text/html"));
    }

    fn fresh_app() -> (axum::Router, AppState) {
        let db = Arc::new(crate::db::Db::open_in_memory().unwrap());
        let state = AppState::new(db, crate::config::Config::default());
        (build_router(state.clone()), state)
    }

    async fn call(
        app: &axum::Router,
        method: &str,
        uri: &str,
        cookie: Option<&str>,
        body: Option<serde_json::Value>,
    ) -> (HttpStatus, axum::http::HeaderMap, serde_json::Value) {
        let mut req = Request::builder().method(method).uri(uri);
        if let Some(c) = cookie {
            req = req.header("cookie", c);
        }
        let body_bytes = match &body {
            Some(v) => {
                req = req.header("content-type", "application/json");
                Body::from(v.to_string())
            }
            None => Body::empty(),
        };
        let resp = app.clone().oneshot(req.body(body_bytes).unwrap()).await.unwrap();
        let status = resp.status();
        let headers = resp.headers().clone();
        let bytes = axum::body::to_bytes(resp.into_body(), usize::MAX).await.unwrap();
        let v: serde_json::Value = serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null);
        (status, headers, v)
    }

    fn cookie_of(headers: &axum::http::HeaderMap) -> String {
        headers.get("set-cookie").unwrap().to_str().unwrap().split(';').next().unwrap().to_string()
    }

    #[cfg(unix)]
    struct CleanupDir(std::path::PathBuf);

    #[cfg(unix)]
    impl Drop for CleanupDir {
        fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.0); }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn stack_delete_persistence_and_failures() {
        use std::fs;
        use std::os::unix::fs::{symlink, PermissionsExt};

        let base = std::env::temp_dir().join(format!("dsd-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&base).unwrap();
        let _cleanup = CleanupDir(base.clone());
        let config = crate::config::Config { stacks_dir: base.clone(), ..Default::default() };
        let restart = || {
            let db = Arc::new(crate::db::Db::open_in_memory().unwrap());
            AppState::new(db, config.clone())
        };
        let state = restart();
        let app = build_router(state.clone());
        let engine = base.join("engine");
        let script = |body: &str| {
            fs::write(&engine, format!("#!/bin/sh\n{body}\n")).unwrap();
            fs::set_permissions(&engine, fs::Permissions::from_mode(0o700)).unwrap();
        };
        let save = || crate::compose::save_stack(
            &state, "demo", engine.to_str().unwrap(), "root", "services: {web: {image: nginx}}",
        ).unwrap();
        let dir = save();
        let yaml = dir.join("compose.yaml");
        let data = dir.join("data");
        fs::write(&data, "keep").unwrap();
        let delete = |uri| call(&app, "DELETE", uri, None, None);
        let uri = "/api/stacks/demo?remove_files=compose";
        let down = r#"test "$#" = 4 && test "$1" = compose && test "$2" = -f && test -f "$3" && test "$4" = down"#;
        script(down);
        for keep in ["/api/stacks/demo", "/api/stacks/demo?remove_files=false"] {
            assert_eq!(delete(keep).await.0, HttpStatus::OK);
            assert!(yaml.exists());
        }
        symlink(&dir, base.join("alias")).unwrap();
        assert_eq!(delete("/api/stacks/alias?remove_files=true").await.0, HttpStatus::BAD_REQUEST);
        fs::remove_file(base.join("alias")).unwrap();

        // Unknown remove_files values are rejected, never guessed.
        assert_eq!(delete("/api/stacks/demo?remove_files=banana").await.0, HttpStatus::BAD_REQUEST);
        assert!(yaml.exists());

        // A symlinked Compose file is refused before `down` runs and its
        // target is never followed or removed.
        let target = base.join("real-target.yaml");
        fs::write(&target, "target").unwrap();
        fs::remove_file(&yaml).unwrap();
        symlink(&target, &yaml).unwrap();
        assert_eq!(delete(uri).await.0, HttpStatus::BAD_REQUEST);
        assert_eq!(fs::read_to_string(&target).unwrap(), "target");
        assert!(yaml.symlink_metadata().unwrap().file_type().is_symlink());
        fs::remove_file(&yaml).unwrap();
        fs::write(&yaml, "services: {web: {image: nginx}}").unwrap();

        script(r#"if test "$1" = compose; then echo 'env file: No such file or directory' >&2; exit 1; fi"#);
        let (status, _, body) = delete(uri).await;
        assert_eq!(status, HttpStatus::INTERNAL_SERVER_ERROR);
        assert!(body["error"].as_str().unwrap().contains("env file"));
        assert!(yaml.exists());

        script(r#"case "$1" in
            compose) echo 'looking up compose provider failed' >&2; exit 1 ;;
            ps) echo abcd ;;
            rm) echo 'removal failed' >&2; exit 1 ;;
        esac"#);
        let (status, _, body) = delete(uri).await;
        assert_eq!(status, HttpStatus::INTERNAL_SERVER_ERROR);
        assert!(body["error"].as_str().unwrap().contains("removal failed"));
        assert!(yaml.exists());

        script(down);
        let alternate = dir.join("docker-compose.yml");
        fs::create_dir(&alternate).unwrap();
        assert_eq!(delete(uri).await.0, HttpStatus::INTERNAL_SERVER_ERROR);
        assert!(yaml.exists());
        fs::remove_dir(&alternate).unwrap();
        fs::copy(&yaml, &alternate).unwrap();
        assert_eq!(delete(uri).await.0, HttpStatus::OK);
        assert!(!yaml.exists() && !alternate.exists() && !dir.join(".dsd-meta.json").exists());
        assert_eq!(fs::read_to_string(&data).unwrap(), "keep");
        let (_, _, body) = call(&build_router(restart()), "GET", "/api/stacks", None, None).await;
        assert_eq!(body["stacks"], serde_json::json!([]));
        assert_eq!(delete(uri).await.0, HttpStatus::NOT_FOUND);

        save();
        script(r#"case "$1" in
            compose) echo 'looking up compose provider failed' >&2; exit 1 ;;
            ps) test "$4" = label=com.docker.compose.project=demo ;;
            *) exit 1 ;;
        esac"#);
        assert_eq!(delete("/api/stacks/demo?remove_files=true").await.0, HttpStatus::OK);
        assert!(!dir.exists());

        // remove_files=true is the escape hatch: even when `down` fails the
        // stale directory is removed, with the failure reported as a warning.
        save();
        script(r#"if test "$1" = compose; then echo 'engine boom' >&2; exit 1; fi"#);
        let (status, _, body) = delete("/api/stacks/demo?remove_files=true").await;
        assert_eq!(status, HttpStatus::OK);
        assert!(body["warning"].as_str().unwrap().contains("engine boom"));
        assert!(!dir.exists());

        // The direct fallback also matches Compose-normalized project labels
        // (containers created by real Compose), not just the raw stack name.
        let mixed_dir = crate::compose::save_stack(
            &state, "MyApp", engine.to_str().unwrap(), "root", "services: {web: {image: nginx}}",
        ).unwrap();
        let marker = base.join("rm-normalized");
        script(&format!(r#"case "$1" in
            compose) echo 'looking up compose provider failed' >&2; exit 1 ;;
            ps) if test "$4" = label=com.docker.compose.project=myapp; then echo abcd; fi ;;
            rm) echo removed > {marker} ;;
            *) exit 1 ;;
        esac"#, marker = marker.display()));
        assert_eq!(delete("/api/stacks/MyApp?remove_files=compose").await.0, HttpStatus::OK);
        assert_eq!(fs::read_to_string(&marker).unwrap().trim(), "removed");
        assert!(!mixed_dir.join("compose.yaml").exists());
        fs::remove_dir_all(base).unwrap();
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn stack_delete_requires_operator() {
        use std::fs;
        use std::os::unix::fs::PermissionsExt;

        let base = std::env::temp_dir().join(format!("dsd-{}", uuid::Uuid::new_v4()));
        fs::create_dir(&base).unwrap();
        let _cleanup = CleanupDir(base.clone());
        let db = Arc::new(crate::db::Db::open_in_memory().unwrap());
        let config = crate::config::Config { stacks_dir: base.clone(), ..Default::default() };
        let state = AppState::new(db, config);
        let app = build_router(state.clone());
        let (_admin, viewer_cookie, operator_cookie) = setup_users(&app).await;
        let engine = base.join("engine");
        fs::write(&engine, "#!/bin/sh\ntest \"$1\" = compose && test \"$4\" = down\n").unwrap();
        fs::set_permissions(&engine, fs::Permissions::from_mode(0o700)).unwrap();
        let dir = crate::compose::save_stack(
            &state, "demo", engine.to_str().unwrap(), "root", "services: {web: {image: nginx}}",
        ).unwrap();
        let uri = "/api/stacks/demo?remove_files=compose";
        assert_eq!(call(&app, "DELETE", uri, None, None).await.0, HttpStatus::UNAUTHORIZED);
        assert_eq!(call(&app, "DELETE", uri, Some(&viewer_cookie), None).await.0, HttpStatus::FORBIDDEN);
        assert!(dir.join("compose.yaml").exists());
        assert_eq!(call(&app, "DELETE", uri, Some(&operator_cookie), None).await.0, HttpStatus::OK);
        assert!(!dir.join("compose.yaml").exists());
    }

    #[tokio::test]
    async fn self_update_status_route_and_skip_flow() {
        let (app, _state) = fresh_app();
        let (status, _h, v) = call(&app, "GET", "/api/self-update/status", None, None).await;
        assert_eq!(status, HttpStatus::OK);
        assert_eq!(v["current_version"], env!("CARGO_PKG_VERSION"));
        assert!(v["latest_version"].is_null());
        assert_eq!(v["update_available"], false);
        assert!(v["release_url"].is_null());
        assert!(v["release_notes"].is_null());
        assert!(v["skipped_version"].is_null());
        assert_eq!(v["auto_update"], false);
        assert_eq!(v["updating"], false);
        assert!(v["last_checked_at"].is_null());
        assert!(v["error"].is_null());
        // Skip persists and is reflected in the status payload.
        let (status, _h, v) = call(&app, "POST", "/api/self-update/skip", None, Some(serde_json::json!({ "version": "v0.1.6" }))).await;
        assert_eq!(status, HttpStatus::OK);
        assert_eq!(v["skipped_version"], "0.1.6");
        let (status, _h, v) = call(&app, "GET", "/api/self-update/status", None, None).await;
        assert_eq!(status, HttpStatus::OK);
        assert_eq!(v["skipped_version"], "0.1.6");
        // Empty version is rejected and does not clobber the stored skip.
        let (status, _h, _v) = call(&app, "POST", "/api/self-update/skip", None, Some(serde_json::json!({ "version": "  " }))).await;
        assert_eq!(status, HttpStatus::BAD_REQUEST);
    }

    #[tokio::test]
    async fn self_update_apply_conflict_guard() {
        let (app, state) = fresh_app();
        state.updating.store(true, std::sync::atomic::Ordering::SeqCst);
        let (status, _h, v) = call(&app, "POST", "/api/self-update/apply", None, None).await;
        assert_eq!(status, HttpStatus::CONFLICT);
        assert!(v["error"].as_str().unwrap().contains("already in progress"));
        let (_s, _h, v) = call(&app, "GET", "/api/self-update/status", None, None).await;
        assert_eq!(v["updating"], true);
    }

    #[tokio::test]
    async fn settings_include_auto_update_and_hostname() {
        let (app, _state) = fresh_app();
        let (status, _h, v) = call(&app, "GET", "/api/settings", None, None).await;
        assert_eq!(status, HttpStatus::OK);
        assert_eq!(v["dsd_auto_update"], false);
        assert!(!v["hostname"].as_str().unwrap().is_empty());
        // Toggle auto-update on.
        let (status, _h, v) = call(&app, "PUT", "/api/settings", None, Some(serde_json::json!({ "dsd_auto_update": true }))).await;
        assert_eq!(status, HttpStatus::OK);
        assert_eq!(v["dsd_auto_update"], true);
        let (_s, _h, v) = call(&app, "GET", "/api/settings", None, None).await;
        assert_eq!(v["dsd_auto_update"], true);
        // Invalid hostname is rejected before any setting is mutated.
        let (status, _h, _v) = call(&app, "PUT", "/api/settings", None,
            Some(serde_json::json!({ "hostname": "-bad-", "dsd_auto_update": false }))).await;
        assert_eq!(status, HttpStatus::BAD_REQUEST);
        let (_s, _h, v) = call(&app, "GET", "/api/settings", None, None).await;
        assert_eq!(v["dsd_auto_update"], true);
    }

    #[tokio::test]
    async fn pods_routes_shape_and_validation() {
        let (app, _state) = fresh_app();
        let (status, _h, v) = call(&app, "GET", "/api/pods", None, None).await;
        assert_eq!(status, HttpStatus::OK);
        assert!(v["pods"].is_array());
        if let Some(pods) = v["pods"].as_array() {
            for p in pods {
                assert!(p["id"].is_string() && p["name"].is_string() && p["status"].is_string());
                assert!(p["runtime_id"].is_string() && p["owner"].is_string());
                assert!(p["created"].is_string() && p["infra_id"].is_string());
                assert!(p["ports"].is_array());
                assert!(p["labels"].is_object() && p["containers"].is_array());
            }
        }
        // Invalid pod names / actions are rejected before any runtime is touched.
        let (status, _h, _v) = call(&app, "POST", "/api/pods", None,
            Some(serde_json::json!({ "runtime_id": "nope", "name": "bad/name!" }))).await;
        assert_eq!(status, HttpStatus::BAD_REQUEST);
        let (status, _h, _v) = call(&app, "POST", "/api/pods/nope/mypod/explode", None, None).await;
        assert_eq!(status, HttpStatus::BAD_REQUEST);
        // Valid shape against an unknown runtime -> 404.
        let (status, _h, _v) = call(&app, "POST", "/api/pods", None,
            Some(serde_json::json!({ "runtime_id": "nope", "name": "good-pod" }))).await;
        assert_eq!(status, HttpStatus::NOT_FOUND);
    }

    #[tokio::test]
    async fn power_routes_require_admin() {
        let (app, _state) = fresh_app();
        // Setup admin, create + login a viewer.
        let (status, h, _v) = call(&app, "POST", "/api/auth/setup", None,
            Some(serde_json::json!({ "username": "admin", "password": "secret123" }))).await;
        assert_eq!(status, HttpStatus::OK);
        let admin_cookie = cookie_of(&h);
        let (status, _h, _v) = call(&app, "POST", "/api/users/dsd", Some(&admin_cookie),
            Some(serde_json::json!({ "username": "viewer1", "password": "secret123", "role": "viewer" }))).await;
        assert_eq!(status, HttpStatus::CREATED);
        let (status, h, _v) = call(&app, "POST", "/api/auth/login", None,
            Some(serde_json::json!({ "username": "viewer1", "password": "secret123" }))).await;
        assert_eq!(status, HttpStatus::OK);
        let viewer_cookie = cookie_of(&h);
        // Unauthenticated -> 401, viewer -> 403. (Admin success is intentionally
        // not exercised here: it would reboot, power off, or restart the server.)
        for uri in ["/api/system/reboot", "/api/system/poweroff", "/api/system/restart-dsd"] {
            let (status, _h, _v) = call(&app, "POST", uri, None, None).await;
            assert_eq!(status, HttpStatus::UNAUTHORIZED, "{uri} must require auth");
            let (status, _h, _v) = call(&app, "POST", uri, Some(&viewer_cookie), None).await;
            assert_eq!(status, HttpStatus::FORBIDDEN, "{uri} must require admin");
        }
        // Alias routes remain unmapped.
        for uri in ["/api/system/shutdown", "/api/system/halt"] {
            let (status, _h, _v) = call(&app, "POST", uri, Some(&admin_cookie), None).await;
            assert_eq!(status, HttpStatus::NOT_FOUND, "{uri} must not exist");
        }
    }

    async fn setup_users(app: &axum::Router) -> (String, String, String) {
        let (status, h, _v) = call(app, "POST", "/api/auth/setup", None,
            Some(serde_json::json!({ "username": "admin", "password": "secret123" }))).await;
        assert_eq!(status, HttpStatus::OK);
        let admin_cookie = cookie_of(&h);
        for (name, role) in [("viewer1", "viewer"), ("operator1", "operator")] {
            let (status, _h, _v) = call(app, "POST", "/api/users/dsd", Some(&admin_cookie),
                Some(serde_json::json!({ "username": name, "password": "secret123", "role": role }))).await;
            assert_eq!(status, HttpStatus::CREATED);
        }
        let login = |app: &axum::Router, name: &'static str| {
            let app = app.clone();
            async move {
                let (status, h, _v) = call(&app, "POST", "/api/auth/login", None,
                    Some(serde_json::json!({ "username": name, "password": "secret123" }))).await;
                assert_eq!(status, HttpStatus::OK);
                cookie_of(&h)
            }
        };
        (admin_cookie, login(app, "viewer1").await, login(app, "operator1").await)
    }

    #[tokio::test]
    async fn host_upgrade_status_route_shape() {
        let (app, _state) = fresh_app();
        let (status, _h, v) = call(&app, "GET", "/api/updates/host/status", None, None).await;
        assert_eq!(status, HttpStatus::OK);
        assert_eq!(v["running"], false);
        assert!(v["manager"].is_null());
        assert!(v["started_at"].is_null());
        assert!(v["finished_at"].is_null());
        assert!(v["success"].is_null());
        assert!(v["exit_code"].is_null());
        assert_eq!(v["output"], "");
        assert!(v["error"].is_null());
    }

    #[tokio::test]
    async fn host_upgrade_apply_auth_password_and_conflict() {
        let (app, state) = fresh_app();
        state.set_test_sudo_password(Some("test-secret".into()));
        let (admin_cookie, viewer_cookie, operator_cookie) = setup_users(&app).await;
        // Viewer / operator are forbidden even with a valid password.
        for cookie in [&viewer_cookie, &operator_cookie] {
            let (status, _h, _v) = call(&app, "POST", "/api/updates/host/apply", Some(cookie),
                Some(serde_json::json!({ "sudo_password": "test-secret" }))).await;
            assert_eq!(status, HttpStatus::FORBIDDEN);
        }
        // Empty password -> 400, wrong password -> 401.
        let (status, _h, v) = call(&app, "POST", "/api/updates/host/apply", Some(&admin_cookie),
            Some(serde_json::json!({ "sudo_password": "" }))).await;
        assert_eq!(status, HttpStatus::BAD_REQUEST);
        assert!(v["error"].as_str().unwrap().contains("sudo password is required"));
        let (status, _h, v) = call(&app, "POST", "/api/updates/host/apply", Some(&admin_cookie),
            Some(serde_json::json!({ "sudo_password": "wrong-password" }))).await;
        assert_eq!(status, HttpStatus::UNAUTHORIZED);
        assert_eq!(v["error"], "Invalid sudo password");
        // Already running -> 409 (with a valid password).
        state.host_updating.store(true, std::sync::atomic::Ordering::SeqCst);
        let (status, _h, v) = call(&app, "POST", "/api/updates/host/apply", Some(&admin_cookie),
            Some(serde_json::json!({ "sudo_password": "test-secret" }))).await;
        assert_eq!(status, HttpStatus::CONFLICT);
        assert!(v["error"].as_str().unwrap().contains("already in progress"));
        state.host_updating.store(false, std::sync::atomic::Ordering::SeqCst);
        // Valid password verifies the auth path cleanly: 200 when a package
        // manager is detected (background task is stubbed under the test
        // hook, so no real OS upgrade runs), otherwise 400 for no manager.
        let (status, _h, v) = call(&app, "POST", "/api/updates/host/apply", Some(&admin_cookie),
            Some(serde_json::json!({ "sudo_password": "test-secret" }))).await;
        assert_ne!(status, HttpStatus::UNAUTHORIZED);
        if crate::collectors::updates::detect_package_manager().is_some() {
            assert_eq!(status, HttpStatus::OK, "expected 200 on a host with a package manager: {v}");
            assert_eq!(v["ok"], true);
            assert_eq!(v["started"], true);
            assert!(v["manager"].as_str().map(|s| !s.is_empty()).unwrap_or(false));
            assert_eq!(v["status"]["running"], true);
            assert_eq!(v["status"]["manager"], v["manager"]);
        } else {
            // No supported manager on this host: auth passed, then 400.
            assert_eq!(status, HttpStatus::BAD_REQUEST, "{v}");
        }
        // Password must not appear in the audit log.
        let audit = state.db.audit_log(50);
        assert!(audit.iter().all(|a| !a.username.contains("test-secret") && !a.action.contains("test-secret") && !a.target.contains("test-secret")));
    }

    #[tokio::test]
    async fn settings_host_auto_update_requires_sudo() {
        let (app, state) = fresh_app();
        state.set_test_sudo_password(Some("test-secret".into()));
        let (status, _h, v) = call(&app, "GET", "/api/settings", None, None).await;
        assert_eq!(status, HttpStatus::OK);
        assert_eq!(v["host_auto_update"], false);
        // Missing password -> 400, setting unchanged.
        let (status, _h, _v) = call(&app, "PUT", "/api/settings", None,
            Some(serde_json::json!({ "host_auto_update": true }))).await;
        assert_eq!(status, HttpStatus::BAD_REQUEST);
        let (_s, _h, v) = call(&app, "GET", "/api/settings", None, None).await;
        assert_eq!(v["host_auto_update"], false);
        // Empty password -> 400, unchanged.
        let (status, _h, _v) = call(&app, "PUT", "/api/settings", None,
            Some(serde_json::json!({ "host_auto_update": true, "sudo_password": "" }))).await;
        assert_eq!(status, HttpStatus::BAD_REQUEST);
        let (_s, _h, v) = call(&app, "GET", "/api/settings", None, None).await;
        assert_eq!(v["host_auto_update"], false);
        // Wrong password -> 401, unchanged.
        let (status, _h, _v) = call(&app, "PUT", "/api/settings", None,
            Some(serde_json::json!({ "host_auto_update": true, "sudo_password": "nope" }))).await;
        assert_eq!(status, HttpStatus::UNAUTHORIZED);
        let (_s, _h, v) = call(&app, "GET", "/api/settings", None, None).await;
        assert_eq!(v["host_auto_update"], false);
        // Updating other settings without touching host_auto_update needs no password.
        let (status, _h, v) = call(&app, "PUT", "/api/settings", None,
            Some(serde_json::json!({ "update_check_interval_hours": 12 }))).await;
        assert_eq!(status, HttpStatus::OK);
        assert_eq!(v["host_auto_update"], false);
        assert_eq!(v["update_check_interval_hours"], 12);
        // Valid password persists true, then false.
        let (status, _h, v) = call(&app, "PUT", "/api/settings", None,
            Some(serde_json::json!({ "host_auto_update": true, "sudo_password": "test-secret" }))).await;
        assert_eq!(status, HttpStatus::OK);
        assert_eq!(v["host_auto_update"], true);
        let (_s, _h, v) = call(&app, "GET", "/api/settings", None, None).await;
        assert_eq!(v["host_auto_update"], true);
        assert_eq!(state.db.setting_get("host_auto_update").as_deref(), Some("1"));
        let (status, _h, v) = call(&app, "PUT", "/api/settings", None,
            Some(serde_json::json!({ "host_auto_update": false, "sudo_password": "test-secret" }))).await;
        assert_eq!(status, HttpStatus::OK);
        assert_eq!(v["host_auto_update"], false);
        assert_eq!(state.db.setting_get("host_auto_update").as_deref(), Some("0"));
        // Audited, and the password was never stored or audited.
        let audit = state.db.audit_log(50);
        assert!(audit.iter().any(|a| a.action == "host-auto-update" && a.target == "enabled"), "missing enabled audit: {audit:?}");
        assert!(audit.iter().any(|a| a.action == "host-auto-update" && a.target == "disabled"));
        assert!(audit.iter().all(|a| !a.username.contains("test-secret") && !a.action.contains("test-secret") && !a.target.contains("test-secret")));
        assert_eq!(state.db.setting_get("sudo_password"), None);
    }

    #[tokio::test]
    async fn hardware_route_returns_valid_json() {
        let (app, _state) = fresh_app();
        let (status, _h, v) = call(&app, "GET", "/api/system/hardware", None, None).await;
        assert_eq!(status, HttpStatus::OK);
        assert!(v["cpu_model"].as_str().map(|s| !s.is_empty()).unwrap_or(false), "cpu_model: {v}");
        assert!(v["cpu_arch"].as_str().map(|s| !s.is_empty()).unwrap_or(false));
        assert!(v["physical_cores"].is_number());
        assert!(v["logical_cores"].is_number());
        assert!(v["cpu_mhz"].is_number());
        assert!(v["memory_total_bytes"].is_number());
        assert!(v["swap_total_bytes"].is_number());
        assert!(v["memory_type"].is_null() || v["memory_type"].is_string());
        assert!(v["memory_speed_mts"].is_null() || v["memory_speed_mts"].is_number());
        assert!(v["board_vendor"].is_null() || v["board_vendor"].is_string());
        assert!(v["board_name"].is_null() || v["board_name"].is_string());
        assert!(v["bios_version"].is_null() || v["bios_version"].is_string());
        assert!(v["gpus"].is_array());
        assert!(v["disks"].is_array());
        assert!(v["nics"].is_array());
        assert!(v["os_name"].as_str().map(|s| !s.is_empty()).unwrap_or(false));
        assert!(v["kernel"].is_string());
        if let Some(disks) = v["disks"].as_array() {
            for d in disks {
                assert!(d["name"].is_string() && d["model"].is_string());
                assert!(d["size_bytes"].is_number() && d["kind"].is_string() && d["transport"].is_string());
            }
        }
        if let Some(nics) = v["nics"].as_array() {
            for n in nics {
                assert!(n["name"].is_string() && n["mac"].is_string() && n["state"].is_string());
                assert!(n["speed_mbps"].is_null() || n["speed_mbps"].is_number());
            }
        }
    }

    #[tokio::test]
    async fn host_shells_list_and_install_validation() {
        let (app, state) = fresh_app();
        state.set_test_sudo_password(Some("test-secret".into()));
        let (admin, viewer, _op) = setup_users(&app).await;
        let (status, _h, v) = call(&app, "GET", "/api/users/host/shells", Some(&viewer), None).await;
        assert_eq!(status, HttpStatus::OK);
        let shells = v["shells"].as_array().unwrap();
        assert!(shells.iter().any(|s| s["name"] == "bash"));
        assert!(shells.iter().all(|s| s["installed"].is_boolean() && s["path"].as_str().unwrap().starts_with('/')));
        // Viewers can't install; unknown shells are rejected before anything runs.
        let (status, _h, _v) = call(&app, "POST", "/api/users/host/shells/install", Some(&viewer),
            Some(serde_json::json!({ "shell": "zsh" }))).await;
        assert_eq!(status, HttpStatus::FORBIDDEN);
        let (status, _h, _v) = call(&app, "POST", "/api/users/host/shells/install", Some(&admin),
            Some(serde_json::json!({ "shell": "/bin/evil; rm -rf /" }))).await;
        assert_eq!(status, HttpStatus::BAD_REQUEST);
    }

    #[tokio::test]
    async fn host_user_create_rejects_missing_shell_and_bad_names() {
        let (app, _state) = fresh_app();
        let (admin, _v, _o) = setup_users(&app).await;
        let (status, _h, v) = call(&app, "POST", "/api/users/host", Some(&admin),
            Some(serde_json::json!({ "username": "dsdtest", "shell": "/usr/bin/definitely-not-a-shell" }))).await;
        assert_eq!(status, HttpStatus::CONFLICT);
        assert!(v["error"].as_str().unwrap().starts_with("shell_not_installed"));
        let (status, _h, _v) = call(&app, "POST", "/api/users/host", Some(&admin),
            Some(serde_json::json!({ "username": "Bad Name;" }))).await;
        assert_eq!(status, HttpStatus::BAD_REQUEST);
    }

    #[tokio::test]
    async fn host_user_delete_guards() {
        let (app, state) = fresh_app();
        state.set_test_sudo_password(Some("test-secret".into()));
        let (admin, viewer, _op) = setup_users(&app).await;
        let (status, _h, _v) = call(&app, "POST", "/api/users/host/someone/delete", Some(&viewer),
            Some(serde_json::json!({}))).await;
        assert_eq!(status, HttpStatus::FORBIDDEN);
        let (status, _h, _v) = call(&app, "POST", "/api/users/host/no-such-user-xyz/delete", Some(&admin),
            Some(serde_json::json!({}))).await;
        assert_eq!(status, HttpStatus::NOT_FOUND);
        // root and the account DSD runs as are protected.
        let (status, _h, _v) = call(&app, "POST", "/api/users/host/root/delete", Some(&admin),
            Some(serde_json::json!({ "sudo_password": "test-secret" }))).await;
        assert_eq!(status, HttpStatus::FORBIDDEN);
        let me = crate::util::parse_passwd().into_iter().find(|e| e.uid == crate::util::current_uid());
        if let Some(me) = me {
            let (status, _h, _v) = call(&app, "POST", &format!("/api/users/host/{}/delete", me.username), Some(&admin),
                Some(serde_json::json!({ "sudo_password": "test-secret" }))).await;
            assert_eq!(status, HttpStatus::FORBIDDEN);
        }
    }

    #[test]
    fn shell_helpers_and_guards() {
        use crate::collectors::users as u;
        assert!(u::valid_username("media-1") && u::valid_username("_svc"));
        assert!(!u::valid_username("Bad") && !u::valid_username("1abc") && !u::valid_username("a b") && !u::valid_username(""));
        assert!(u::delete_block_reason("root", 0, 1000).is_some());
        assert!(u::delete_block_reason("daemon", 2, 1000).is_some());
        assert!(u::delete_block_reason("me", 1000, 1000).is_some());
        assert!(u::delete_block_reason("other", 1001, 1000).is_none());
        let (p, a) = u::install_command("apt-get", "zsh").unwrap();
        assert_eq!((p.as_str(), a.last().unwrap().as_str()), ("apt-get", "zsh"));
        assert!(a.contains(&"-y".to_string()));
        assert!(u::install_command("dnf", "fish").unwrap().1.contains(&"install".to_string()));
        assert!(u::install_command("nope", "zsh").is_none());
        assert!(u::shell_options().iter().any(|s| s["name"] == "nologin"));
    }

    #[tokio::test]
    async fn files_endpoints_roundtrip_and_guards() {
        let (app, _state) = fresh_app();
        let (admin, viewer, operator) = setup_users(&app).await;

        // Viewer is forbidden from browsing host files
        let (status, _, _) = call(&app, "GET", "/api/files/accounts", Some(&viewer), None).await;
        assert_eq!(status, HttpStatus::FORBIDDEN);
        let (status, _, _) = call(&app, "GET", "/api/files/accounts", None, None).await;
        assert_eq!(status, HttpStatus::UNAUTHORIZED);

        // Operator can list accounts and gets a default account
        let (status, _, accts) = call(&app, "GET", "/api/files/accounts", Some(&operator), None).await;
        assert_eq!(status, HttpStatus::OK);
        let default_acct = accts["default_account"].as_str().unwrap().to_string();
        assert!(!default_acct.is_empty());
        assert!(accts["accounts"].as_array().unwrap().iter().any(|a| a["is_default"] == true));

        // Work inside an isolated temp directory
        let tmp = std::env::temp_dir().join(format!("dsd-files-api-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();
        let tmp_s = tmp.to_string_lossy().to_string();
        let enc_tmp: String = url::form_urlencoded::byte_serialize(tmp_s.as_bytes()).collect();

        // mkdir
        let (status, _, _) = call(
            &app,
            "POST",
            "/api/files/mkdir",
            Some(&operator),
            Some(serde_json::json!({ "account": default_acct, "path": tmp_s, "name": "photos" })),
        )
        .await;
        assert_eq!(status, HttpStatus::OK);

        // create a hidden dotfile and a nested file inside photos for size calculation
        let photos_path = format!("{tmp_s}/photos");
        std::fs::write(format!("{photos_path}/pic.bin"), vec![1u8; 2048]).unwrap();
        std::fs::write(format!("{tmp_s}/.secret"), b"dot").unwrap();

        // list hides dotfiles by default and computes real folder size + totals
        let (status, _, listed) = call(
            &app,
            "GET",
            &format!("/api/files/list?account={default_acct}&path={enc_tmp}"),
            Some(&operator),
            None,
        )
        .await;
        assert_eq!(status, HttpStatus::OK);
        let entries = listed["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["name"], "photos");
        assert_eq!(entries[0]["size"], 2048);
        assert_eq!(listed["max_entry_size"], 2048);
        assert_eq!(listed["total_size_bytes"], 2048);

        // show_hidden=1 reveals dotfiles
        let (status, _, listed_h) = call(
            &app,
            "GET",
            &format!("/api/files/list?account={default_acct}&path={enc_tmp}&show_hidden=1"),
            Some(&operator),
            None,
        )
        .await;
        assert_eq!(status, HttpStatus::OK);
        assert!(listed_h["entries"].as_array().unwrap().iter().any(|e| e["name"] == ".secret"));

        // raw streaming upload (text file)
        let upload_uri = format!("/api/files/upload?account={default_acct}&dir={enc_tmp}&name=hello.txt");
        let req = Request::builder()
            .method("POST")
            .uri(&upload_uri)
            .header("cookie", &operator)
            .header("content-type", "application/octet-stream")
            .body(Body::from("hello rustyfiles"))
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), HttpStatus::OK);

        // preview text file
        let hello_enc: String = url::form_urlencoded::byte_serialize(format!("{tmp_s}/hello.txt").as_bytes()).collect();
        let (status, _, prev) = call(
            &app,
            "GET",
            &format!("/api/files/preview?account={default_acct}&path={hello_enc}"),
            Some(&operator),
            None,
        )
        .await;
        assert_eq!(status, HttpStatus::OK);
        assert_eq!(prev["kind"], "text");
        assert_eq!(prev["content"], "hello rustyfiles");

        // rename folder and verify preview reports its real size & item count
        let (status, _, _) = call(
            &app,
            "POST",
            "/api/files/rename",
            Some(&admin),
            Some(serde_json::json!({ "account": default_acct, "path": photos_path, "new_name": "gallery" })),
        )
        .await;
        assert_eq!(status, HttpStatus::OK);
        let gallery_enc: String = url::form_urlencoded::byte_serialize(format!("{tmp_s}/gallery").as_bytes()).collect();
        let (status, _, dir_prev) = call(
            &app,
            "GET",
            &format!("/api/files/preview?account={default_acct}&path={gallery_enc}"),
            Some(&operator),
            None,
        )
        .await;
        assert_eq!(status, HttpStatus::OK);
        assert_eq!(dir_prev["kind"], "dir");
        assert_eq!(dir_prev["size"], 2048);
        assert_eq!(dir_prev["item_count"], 1);

        // settings expose and persist file_manager_idle_timeout_hours (default 3)
        let (status, _, s_get) = call(&app, "GET", "/api/settings", Some(&operator), None).await;
        assert_eq!(status, HttpStatus::OK);
        assert_eq!(s_get["file_manager_idle_timeout_hours"], 3);
        let (status, _, s_put) = call(
            &app,
            "PUT",
            "/api/settings",
            Some(&admin),
            Some(serde_json::json!({ "file_manager_idle_timeout_hours": 6 })),
        )
        .await;
        assert_eq!(status, HttpStatus::OK);
        assert_eq!(s_put["file_manager_idle_timeout_hours"], 6);

        // protected delete refused
        let (status, _, _) = call(
            &app,
            "POST",
            "/api/files/delete",
            Some(&admin),
            Some(serde_json::json!({ "account": default_acct, "paths": ["/etc"] })),
        )
        .await;
        assert_eq!(status, HttpStatus::BAD_REQUEST);

        // persist and restore file manager state
        let state_payload = serde_json::json!({
            "state": {
                "activeAccount": default_acct,
                "openAccounts": [default_acct],
                "tabs": {}
            }
        });
        let (status, _, _) = call(&app, "PUT", "/api/files/state", Some(&operator), Some(state_payload)).await;
        assert_eq!(status, HttpStatus::OK);
        let (status, _, saved) = call(&app, "GET", "/api/files/state", Some(&operator), None).await;
        assert_eq!(status, HttpStatus::OK);
        assert_eq!(saved["state"]["activeAccount"], default_acct);

        // SVG raw preview carries sandbox CSP header
        let svg_uri = format!("/api/files/upload?account={default_acct}&dir={enc_tmp}&name=icon.svg");
        let req = Request::builder()
            .method("POST")
            .uri(&svg_uri)
            .header("cookie", &operator)
            .body(Body::from("<svg xmlns='http://www.w3.org/2000/svg'></svg>"))
            .unwrap();
        assert_eq!(app.clone().oneshot(req).await.unwrap().status(), HttpStatus::OK);
        let svg_enc: String = url::form_urlencoded::byte_serialize(format!("{tmp_s}/icon.svg").as_bytes()).collect();
        let req = Request::builder()
            .method("GET")
            .uri(format!("/api/files/raw?account={default_acct}&path={svg_enc}"))
            .header("cookie", &operator)
            .body(Body::empty())
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), HttpStatus::OK);
        assert!(resp.headers().get(header::CONTENT_SECURITY_POLICY).unwrap().to_str().unwrap().contains("sandbox"));
        assert_eq!(resp.headers().get(header::X_CONTENT_TYPE_OPTIONS).unwrap(), "nosniff");

        // move file into gallery
        let (status, _, mv) = call(
            &app,
            "POST",
            "/api/files/move",
            Some(&operator),
            Some(serde_json::json!({
                "account": default_acct,
                "paths": [format!("{tmp_s}/hello.txt")],
                "destination": format!("{tmp_s}/gallery")
            })),
        )
        .await;
        assert_eq!(status, HttpStatus::OK);
        assert_eq!(mv["moved"], 1);

        // delete gallery cleans up
        let (status, _, del) = call(
            &app,
            "POST",
            "/api/files/delete",
            Some(&operator),
            Some(serde_json::json!({ "account": default_acct, "paths": [format!("{tmp_s}/gallery")] })),
        )
        .await;
        assert_eq!(status, HttpStatus::OK);
        assert_eq!(del["deleted"], 1);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
