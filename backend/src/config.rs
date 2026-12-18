use serde::Deserialize;
use std::path::PathBuf;

#[derive(Debug, Default, Deserialize)]
pub struct TomlConfig {
    pub host: Option<String>,
    pub port: Option<u16>,
    pub db: Option<String>,
    pub stacks_dir: Option<String>,
}

impl TomlConfig {
    pub fn from_file(path: &std::path::Path) -> Option<Self> {
        let text = std::fs::read_to_string(path).ok()?;
        toml::from_str(&text).ok()
    }
    pub fn apply(&self, cfg: &mut Config) {
        if let Some(h) = &self.host { if !h.is_empty() { cfg.host = h.clone(); } }
        if let Some(p) = self.port { cfg.port = p; }
        if let Some(d) = &self.db { if !d.is_empty() { cfg.db_path = PathBuf::from(d); } }
        if let Some(s) = &self.stacks_dir { if !s.is_empty() { cfg.stacks_dir = PathBuf::from(s); } }
    }
}

#[derive(Debug, Clone)]
pub struct Config {
    pub host: String,
    pub port: u16,
    pub db_path: PathBuf,
    pub stacks_dir: PathBuf,
    pub dev: bool,
    /// Accept `Tailscale-User-Login` header (set by `tailscale serve`) as auth.
    pub tailscale_auth: bool,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            host: "0.0.0.0".into(),
            port: 8440,
            db_path: PathBuf::from("dsd.db"),
            stacks_dir: PathBuf::from("stacks"),
            dev: false,
            tailscale_auth: true,
        }
    }
}

impl Config {
    pub fn from_env_and_args() -> Self {
        let mut cfg = Config::default();
        // Optional dsd.toml in the working directory (lowest precedence).
        if let Some(tc) = TomlConfig::from_file(std::path::Path::new("dsd.toml")) {
            tc.apply(&mut cfg);
        }
        if let Ok(v) = std::env::var("DSD_HOST") { if !v.is_empty() { cfg.host = v; } }
        if let Ok(v) = std::env::var("HOST") { if !v.is_empty() && cfg.host == "0.0.0.0" { cfg.host = v; } }
        if let Ok(v) = std::env::var("PORT") {
            if let Ok(p) = v.parse::<u16>() { cfg.port = p; }
        }
        if let Ok(v) = std::env::var("DSD_PORT") {
            if let Ok(p) = v.parse::<u16>() { cfg.port = p; }
        }
        if let Ok(v) = std::env::var("DSD_DB") { if !v.is_empty() { cfg.db_path = PathBuf::from(v); } }
        if let Ok(v) = std::env::var("DSD_STACKS_DIR").or_else(|_| std::env::var("STACKS_DIR")) {
            if !v.is_empty() { cfg.stacks_dir = PathBuf::from(v); }
        }
        if let Ok(v) = std::env::var("DSD_TAILSCALE_AUTH") {
            cfg.tailscale_auth = matches!(v.to_ascii_lowercase().as_str(), "1" | "true" | "yes" | "on");
        }

        let args: Vec<String> = std::env::args().collect();
        let mut i = 1;
        while i < args.len() {
            let a = &args[i];
            let mut inline_val: Option<String> = None;
            let key = if let Some((k, v)) = a.split_once('=') {
                inline_val = Some(v.to_string());
                k.to_string()
            } else { a.clone() };
            let take = |i: &mut usize, inline: &Option<String>| -> Option<String> {
                if let Some(v) = inline { return Some(v.clone()); }
                *i += 1;
                args.get(*i).cloned()
            };
            match key.as_str() {
                "--port" => { if let Some(v) = take(&mut i, &inline_val) { if let Ok(p) = v.parse() { cfg.port = p; } } }
                "--host" => { if let Some(v) = take(&mut i, &inline_val) { cfg.host = v; } }
                "--db" => { if let Some(v) = take(&mut i, &inline_val) { cfg.db_path = PathBuf::from(v); } }
                "--stacks-dir" | "--stacks" => { if let Some(v) = take(&mut i, &inline_val) { cfg.stacks_dir = PathBuf::from(v); } }
                "--dev" => cfg.dev = true,
                "--tailscale-auth" => cfg.tailscale_auth = true,
                "--no-tailscale-auth" => cfg.tailscale_auth = false,
                "--help" | "-h" => {
                    println!("DSD v{} — Dank Server Dashboard\nUsage: dsd [--host 0.0.0.0] [--port 8440] [--db dsd.db] [--stacks-dir stacks] [--dev] [--no-tailscale-auth]", env!("CARGO_PKG_VERSION"));
                    std::process::exit(0);
                }
                "--version" | "-V" => { println!("dsd {}", env!("CARGO_PKG_VERSION")); std::process::exit(0); }
                _ => {}
            }
            i += 1;
        }
        cfg
    }

    pub fn frontend_dist(&self) -> PathBuf {
        // Disk dist wins when present (dev / freshly built frontend); the
        // embedded copy is the fallback in main.rs.
        if let Ok(v) = std::env::var("DSD_FRONTEND_DIST") {
            if !v.is_empty() { return PathBuf::from(v); }
        }
        PathBuf::from("frontend").join("dist")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn toml_config_parses() {
        let tc: TomlConfig = toml::from_str("host = \"127.0.0.1\"\nport = 9000\ndb = \"/tmp/x.db\"\n").unwrap();
        let mut cfg = Config::default();
        tc.apply(&mut cfg);
        assert_eq!(cfg.host, "127.0.0.1");
        assert_eq!(cfg.port, 9000);
    }
    #[test]
    fn defaults_match_contract() {
        let c = Config::default();
        assert_eq!(c.port, 8440);
        assert_eq!(c.host, "0.0.0.0");
        assert!(c.tailscale_auth);
    }
}
