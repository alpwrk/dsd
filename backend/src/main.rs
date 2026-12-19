mod auth;
mod collectors;
mod compose;
mod config;
mod db;
mod handlers;
mod models;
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
<style>body{font-family:system-ui,sans-serif;background:#0f1115;color:#e6e6e6;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0}main{max-width:560px;text-align:center;padding:2rem}code{background:#1c1f26;padding:.15em .4em;border-radius:4px}</style>\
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
        .route("/api/containers/{runtime_id}/{id}/{action}", post(handlers::container_action))
        .route("/api/containers/{runtime_id}/{id}/logs", get(handlers::container_logs))
        .route("/api/ws/containers/{runtime_id}/{id}/logs", get(ws::ws_container_logs))
        // Stacks
        .route("/api/stacks", get(handlers::stacks).post(handlers::create_stack))
        .route("/api/stacks/{name}", put(handlers::update_stack).delete(handlers::delete_stack))
        // Docker Hub & updates
        .route("/api/appstore/catalog", get(handlers::appstore_catalog))
        .route("/api/appstore/search", get(handlers::appstore_search))
        .route("/api/appstore/repo", get(handlers::appstore_repo))
        .route("/api/appstore/tags", get(handlers::appstore_tags))
        .route("/api/appstore/deploy", post(handlers::appstore_deploy))
        .route("/api/updates", get(handlers::updates))
        .route("/api/updates/check", post(handlers::updates_check))
        .route("/api/updates/apply", post(handlers::updates_apply))
        // Tailscale
        .route("/api/tailscale/status", get(handlers::tailscale_status))
        .route("/api/tailscale/install", post(handlers::tailscale_install))
        .route("/api/ws/tailscale/install/{job_id}", get(ws::ws_tailscale_install))
        .route("/api/tailscale/login", post(handlers::tailscale_login))
        .route("/api/tailscale/serve", post(handlers::tailscale_serve))
        // Users
        .route("/api/users/host", get(handlers::host_users_list).post(handlers::host_user_create))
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
        assert!(v["needs_setup"].as_bool().unwrap());
        assert!(v["hostname"].as_str().unwrap().len() > 0);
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
}
