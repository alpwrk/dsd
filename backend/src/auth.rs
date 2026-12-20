use crate::models::UserInfo;
use argon2::{
    password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString},
    Argon2,
};
use rand::RngCore;
use sha2::{Digest, Sha256};

pub fn hash_password(pw: &str) -> anyhow::Result<String> {
    let mut salt_bytes = [0u8; 16];
    rand::thread_rng().fill_bytes(&mut salt_bytes);
    let salt = SaltString::encode_b64(&salt_bytes).map_err(|e| anyhow::anyhow!("salt failed: {e}"))?;
    let hash = Argon2::default()
        .hash_password(pw.as_bytes(), &salt)
        .map_err(|e| anyhow::anyhow!("argon2 hash failed: {e}"))?;
    Ok(hash.to_string())
}

pub fn verify_password(pw: &str, stored: &str) -> bool {
    match PasswordHash::new(stored) {
        Ok(parsed) => Argon2::default().verify_password(pw.as_bytes(), &parsed).is_ok(),
        Err(_) => false,
    }
}

fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = Vec::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize]);
        out.push(HEX[(b & 0x0f) as usize]);
    }
    String::from_utf8(out).expect("hex bytes are valid ASCII")
}

/// Random hex session token (32 bytes entropy). The DB stores only its SHA-256.
pub fn new_token() -> String {
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    hex_encode(&bytes)
}

pub fn token_hash(token: &str) -> String {
    let mut h = Sha256::new();
    h.update(token.as_bytes());
    hex_encode(&h.finalize())
}

pub fn parse_cookie(headers: &axum::http::HeaderMap, name: &str) -> Option<String> {
    let raw = headers.get(axum::http::header::COOKIE)?.to_str().ok()?;
    for part in raw.split(';') {
        let part = part.trim();
        if let Some((k, v)) = part.split_once('=') {
            if k.trim() == name { return Some(v.trim().to_string()); }
        }
    }
    None
}

pub fn host_account_name() -> String {
    if let Ok(u) = std::env::var("USER") {
        let u = u.trim();
        if !u.is_empty() {
            return sanitize_username(u);
        }
    }
    if let Ok(u) = std::env::var("LOGNAME") {
        let u = u.trim();
        if !u.is_empty() {
            return sanitize_username(u);
        }
    }
    if let Ok(out) = std::process::Command::new("id").arg("-un").output() {
        if out.status.success() {
            let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !s.is_empty() {
                return sanitize_username(&s);
            }
        }
    }
    "root".into()
}

pub fn session_cookie_for_mode(token: &str, mode: &str) -> String {
    match mode {
        // Session cookie (no Max-Age) so reopening the browser clears it too.
        "always" => format!("dsd_session={token}; HttpOnly; Path=/; SameSite=Lax"),
        // Persistent cookie (1 year) for once-per-device logins.
        _ => format!("dsd_session={token}; HttpOnly; Path=/; SameSite=Lax; Max-Age={}", 365 * 24 * 3600),
    }
}
pub fn clear_cookie() -> String {
    "dsd_session=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0".to_string()
}

pub fn role_ok(user: &UserInfo, min: &str) -> bool {
    let need = match min { "admin" => 3, "operator" => 2, _ => 1 };
    user.rank() >= need
}

pub fn sanitize_username(raw: &str) -> String {
    let s: String = raw.chars().map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' { c } else { '_' }).collect();
    let s = s.trim_matches('_').to_string();
    if s.is_empty() { "tailscale-user".into() } else { s.chars().take(64).collect() }
}

#[derive(Debug, Clone)]
pub struct ApiErr(pub String, pub u16);
impl ApiErr {
    pub fn bad(msg: &str) -> Self { Self(msg.into(), 400) }
    pub fn unauth() -> Self { Self("authentication required".into(), 401) }
    pub fn forbidden() -> Self { Self("insufficient permissions".into(), 403) }
    pub fn not_found(msg: &str) -> Self { Self(msg.into(), 404) }
    pub fn internal(msg: String) -> Self { Self(msg, 500) }
}
impl From<anyhow::Error> for ApiErr {
    fn from(e: anyhow::Error) -> Self { Self(e.to_string(), 500) }
}
impl axum::response::IntoResponse for ApiErr {
    fn into_response(self) -> axum::response::Response {
        let status = axum::http::StatusCode::from_u16(self.1).unwrap_or(axum::http::StatusCode::INTERNAL_SERVER_ERROR);
        (status, axum::Json(serde_json::json!({ "error": self.0 }))).into_response()
    }
}
pub type ApiResult<T> = Result<T, ApiErr>;

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn argon2_roundtrip_and_token() {
        let h = hash_password("correct horse battery staple").unwrap();
        assert!(verify_password("correct horse battery staple", &h));
        assert!(!verify_password("wrong", &h));
        let t = new_token();
        assert_eq!(t.len(), 64);
        assert_ne!(token_hash(&t), t);
        assert_eq!(token_hash(&t), token_hash(&t));
    }
    #[test]
    fn roles_ordered() {
        let admin = UserInfo { id: 1, username: "a".into(), role: "admin".into(), created_at: String::new() };
        let viewer = UserInfo { id: 2, username: "v".into(), role: "viewer".into(), created_at: String::new() };
        assert!(role_ok(&admin, "admin"));
        assert!(!role_ok(&viewer, "operator"));
        assert!(role_ok(&viewer, "viewer"));
    }
}
