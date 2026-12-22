use crate::models::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;

fn p(host: u16, container: u16) -> PortMapping {
    PortMapping { host, container, proto: "tcp".into() }
}
fn v(host: &str, container: &str) -> VolumeMapping {
    VolumeMapping { host: host.into(), container: container.into(), mode: None }
}
fn v_mode(host: &str, container: &str, mode: &str) -> VolumeMapping {
    VolumeMapping { host: host.into(), container: container.into(), mode: Some(mode.into()) }
}
fn e(key: &str, value: &str, description: &str) -> EnvVar {
    EnvVar { key: key.into(), value: value.into(), description: description.into(), required: None, generate: None }
}
fn e_req(key: &str, value: &str, description: &str) -> EnvVar {
    EnvVar { key: key.into(), value: value.into(), description: description.into(), required: Some(true), generate: None }
}
fn e_secret(key: &str, description: &str) -> EnvVar {
    EnvVar { key: key.into(), value: String::new(), description: description.into(), required: Some(true), generate: Some("secret".into()) }
}

const IMMICH_COMPOSE_TEMPLATE: &str = r#"services:
  immich-server:
    image: ghcr.io/immich-app/immich-server:${IMMICH_VERSION:-release}
    volumes:
      - ${UPLOAD_LOCATION}:/data
      - /etc/localtime:/etc/localtime:ro
    env_file:
      - .env
    environment:
      DB_HOSTNAME: database
      REDIS_HOSTNAME: redis
    ports:
      - "${IMMICH_PORT:-2283}:2283/tcp"
    depends_on:
      - redis
      - database
    restart: unless-stopped

  immich-machine-learning:
    image: ghcr.io/immich-app/immich-machine-learning:${IMMICH_VERSION:-release}
    volumes:
      - model-cache:/cache
    env_file:
      - .env
    restart: unless-stopped

  redis:
    image: docker.io/valkey/valkey:9-alpine
    healthcheck:
      test: ["CMD-SHELL", "valkey-cli ping | grep -q PONG"]
      interval: 5s
      timeout: 5s
      retries: 5
    restart: unless-stopped

  database:
    image: ghcr.io/immich-app/postgres:19-vectorchord1.5.0
    environment:
      POSTGRES_PASSWORD: ${DB_PASSWORD}
      POSTGRES_USER: ${DB_USERNAME}
      POSTGRES_DB: ${DB_DATABASE_NAME}
      POSTGRES_INITDB_ARGS: "--data-checksums"
    volumes:
      - ${DB_DATA_LOCATION}:/var/lib/postgresql/data
    shm_size: 128mb
    healthcheck:
      test: ["CMD-SHELL", "pg_isready --username=${DB_USERNAME} --dbname=${DB_DATABASE_NAME}"]
      interval: 5s
      timeout: 5s
      retries: 10
    restart: unless-stopped

volumes:
  model-cache: {}
"#;

pub fn catalog() -> Vec<CatalogApp> {
    vec![
        CatalogApp {
            id: "nextcloud".into(),
            name: "Nextcloud".into(),
            tagline: "Self-hosted files, calendar and collaboration suite".into(),
            category: "Productivity".into(),
            image: "nextcloud".into(),
            tag: "latest".into(),
            icon: "cloud".into(),
            ports: vec![p(8082, 80)],
            volumes: vec![v("/data/nextcloud/html", "/var/www/html")],
            env: vec![],
            recommended_engine: "podman".into(),
            aliases: vec!["library/nextcloud".into(), "docker.io/library/nextcloud".into(), "nextcloud".into()],
            compose_yaml: None,
            web_port: Some(8082),
            notes: Some("Uses built-in SQLite on first launch; complete admin setup in the browser.".into()),
        },
        CatalogApp {
            id: "minecraft".into(),
            name: "Minecraft Server".into(),
            tagline: "Java Edition Minecraft server with automatic version management".into(),
            category: "Gaming".into(),
            image: "itzg/minecraft-server".into(),
            tag: "latest".into(),
            icon: "gamepad".into(),
            ports: vec![p(25565, 25565)],
            volumes: vec![v("/data/minecraft", "/data")],
            env: vec![
                e_req("EULA", "TRUE", "Required: accept the Mojang Minecraft EULA"),
                e("TYPE", "VANILLA", "Server type (VANILLA, PAPER, FORGE, FABRIC)"),
                e("MEMORY", "2G", "JVM heap memory allocation"),
            ],
            recommended_engine: "podman".into(),
            aliases: vec!["itzg/minecraft-server".into(), "docker.io/itzg/minecraft-server".into()],
            compose_yaml: None,
            web_port: None,
            notes: Some("Deploying with EULA=TRUE indicates acceptance of the Minecraft EULA (aka.ms/MinecraftEULA).".into()),
        },
        CatalogApp {
            id: "immich".into(),
            name: "Immich".into(),
            tagline: "Self-hosted photo and video backup stack (server, ML, Valkey, Postgres)".into(),
            category: "Photos".into(),
            image: "ghcr.io/immich-app/immich-server".into(),
            tag: "release".into(),
            icon: "image".into(),
            ports: vec![p(2283, 2283)],
            volumes: vec![],
            env: vec![
                e_req("IMMICH_PORT", "2283", "Host HTTP port for the Immich web UI"),
                e_req("UPLOAD_LOCATION", "/data/immich/library", "Host directory for uploaded photos and videos"),
                e_req("DB_DATA_LOCATION", "/data/immich/postgres", "Host directory for PostgreSQL data"),
                e_secret("DB_PASSWORD", "PostgreSQL password (auto-generated)"),
                e("DB_USERNAME", "postgres", "PostgreSQL username"),
                e("DB_DATABASE_NAME", "immich", "PostgreSQL database name"),
                e("IMMICH_VERSION", "release", "Immich release tag"),
            ],
            recommended_engine: "podman".into(),
            aliases: vec![
                "ghcr.io/immich-app/immich-server".into(),
                "immich-app/immich-server".into(),
                "immich".into(),
            ],
            compose_yaml: Some(IMMICH_COMPOSE_TEMPLATE.into()),
            web_port: Some(2283),
            notes: Some("Official 4-service stack using ghcr.io/immich-app images, Valkey, and VectorChord Postgres.".into()),
        },
        CatalogApp {
            id: "home-assistant".into(),
            name: "Home Assistant".into(),
            tagline: "Open-source home automation hub".into(),
            category: "Smart Home".into(),
            image: "ghcr.io/home-assistant/home-assistant".into(),
            tag: "stable".into(),
            icon: "home".into(),
            ports: vec![p(8123, 8123)],
            volumes: vec![v("/data/home-assistant", "/config")],
            env: vec![e("TZ", "UTC", "Timezone")],
            recommended_engine: "podman".into(),
            aliases: vec![
                "homeassistant/home-assistant".into(),
                "docker.io/homeassistant/home-assistant".into(),
                "ghcr.io/home-assistant/home-assistant".into(),
            ],
            compose_yaml: None,
            web_port: Some(8123),
            notes: Some("Web UI listens on port 8123. Switch to host networking in Stacks if LAN mDNS/UPnP discovery is needed.".into()),
        },
        CatalogApp {
            id: "jellyfin".into(),
            name: "Jellyfin".into(),
            tagline: "Media server for movies, music and photos".into(),
            category: "Media".into(),
            image: "jellyfin/jellyfin".into(),
            tag: "latest".into(),
            icon: "film".into(),
            ports: vec![p(8096, 8096)],
            volumes: vec![v("/data/jellyfin/config", "/config"), v("/data/media", "/media")],
            env: vec![e("TZ", "UTC", "Timezone")],
            recommended_engine: "podman".into(),
            aliases: vec!["jellyfin/jellyfin".into(), "lscr.io/linuxserver/jellyfin".into()],
            compose_yaml: None,
            web_port: Some(8096),
            notes: None,
        },
        CatalogApp {
            id: "vaultwarden".into(),
            name: "Vaultwarden".into(),
            tagline: "Lightweight Bitwarden-compatible password manager".into(),
            category: "Security".into(),
            image: "vaultwarden/server".into(),
            tag: "latest".into(),
            icon: "lock".into(),
            ports: vec![p(8080, 80)],
            volumes: vec![v("/data/vaultwarden", "/data")],
            env: vec![e("SIGNUPS_ALLOWED", "true", "Allow new account registrations")],
            recommended_engine: "podman".into(),
            aliases: vec!["vaultwarden/server".into()],
            compose_yaml: None,
            web_port: Some(8080),
            notes: None,
        },
        CatalogApp {
            id: "pihole".into(),
            name: "Pi-hole".into(),
            tagline: "Network-wide DNS adblocking".into(),
            category: "Network".into(),
            image: "pihole/pihole".into(),
            tag: "latest".into(),
            icon: "shield".into(),
            ports: vec![p(53, 53), PortMapping { host: 53, container: 53, proto: "udp".into() }, p(8081, 80)],
            volumes: vec![v("/data/pihole/etc-pihole", "/etc/pihole")],
            env: vec![e("TZ", "UTC", "Timezone"), e_secret("FTLCONF_webserver_api_password", "Admin web password")],
            recommended_engine: "podman".into(),
            aliases: vec!["pihole/pihole".into()],
            compose_yaml: None,
            web_port: Some(8081),
            notes: None,
        },
        CatalogApp {
            id: "uptime-kuma".into(),
            name: "Uptime Kuma".into(),
            tagline: "Self-hosted uptime monitoring and status pages".into(),
            category: "Monitoring".into(),
            image: "louislam/uptime-kuma".into(),
            tag: "1".into(),
            icon: "activity".into(),
            ports: vec![p(3001, 3001)],
            volumes: vec![v("/data/uptime-kuma", "/app/data")],
            env: vec![],
            recommended_engine: "podman".into(),
            aliases: vec!["louislam/uptime-kuma".into()],
            compose_yaml: None,
            web_port: Some(3001),
            notes: None,
        },
        CatalogApp {
            id: "npm".into(),
            name: "Nginx Proxy Manager".into(),
            tagline: "Reverse proxy with web UI and Let's Encrypt".into(),
            category: "Network".into(),
            image: "jc21/nginx-proxy-manager".into(),
            tag: "latest".into(),
            icon: "globe".into(),
            ports: vec![p(80, 80), p(443, 443), p(81, 81)],
            volumes: vec![v("/data/npm/data", "/data"), v("/data/npm/letsencrypt", "/etc/letsencrypt")],
            env: vec![],
            recommended_engine: "podman".into(),
            aliases: vec!["jc21/nginx-proxy-manager".into()],
            compose_yaml: None,
            web_port: Some(81),
            notes: None,
        },
        CatalogApp {
            id: "caddy".into(),
            name: "Caddy".into(),
            tagline: "Automatic HTTPS web server and reverse proxy".into(),
            category: "Network".into(),
            image: "caddy".into(),
            tag: "latest".into(),
            icon: "server".into(),
            ports: vec![p(8080, 80), p(8443, 443)],
            volumes: vec![v("/data/caddy/data", "/data"), v("/data/caddy/config", "/config")],
            env: vec![],
            recommended_engine: "podman".into(),
            aliases: vec!["caddy".into(), "library/caddy".into()],
            compose_yaml: None,
            web_port: Some(8080),
            notes: None,
        },
        CatalogApp {
            id: "syncthing".into(),
            name: "Syncthing".into(),
            tagline: "Peer-to-peer file synchronisation".into(),
            category: "Files".into(),
            image: "syncthing/syncthing".into(),
            tag: "latest".into(),
            icon: "refresh".into(),
            ports: vec![p(8384, 8384), p(22000, 22000)],
            volumes: vec![v("/data/syncthing", "/var/syncthing")],
            env: vec![e("PUID", "1000", "User id"), e("PGID", "1000", "Group id")],
            recommended_engine: "podman".into(),
            aliases: vec!["syncthing/syncthing".into(), "lscr.io/linuxserver/syncthing".into()],
            compose_yaml: None,
            web_port: Some(8384),
            notes: None,
        },
        CatalogApp {
            id: "grafana".into(),
            name: "Grafana".into(),
            tagline: "Dashboards for metrics, logs and traces".into(),
            category: "Monitoring".into(),
            image: "grafana/grafana".into(),
            tag: "latest".into(),
            icon: "chart".into(),
            ports: vec![p(3000, 3000)],
            volumes: vec![v("/data/grafana", "/var/lib/grafana")],
            env: vec![e("GF_SECURITY_ADMIN_PASSWORD", "admin", "Initial admin password")],
            recommended_engine: "podman".into(),
            aliases: vec!["grafana/grafana".into(), "grafana/grafana-oss".into()],
            compose_yaml: None,
            web_port: Some(3000),
            notes: None,
        },
        CatalogApp {
            id: "portainer".into(),
            name: "Portainer".into(),
            tagline: "Container management web UI".into(),
            category: "Management".into(),
            image: "portainer/portainer-ce".into(),
            tag: "latest".into(),
            icon: "box".into(),
            ports: vec![p(9443, 9443), p(9000, 9000)],
            volumes: vec![v("portainer_data", "/data"), v_mode("/var/run/docker.sock", "/var/run/docker.sock", "none")],
            env: vec![],
            recommended_engine: "docker".into(),
            aliases: vec!["portainer/portainer-ce".into()],
            compose_yaml: None,
            web_port: Some(9000),
            notes: None,
        },
        CatalogApp {
            id: "overseerr".into(),
            name: "Overseerr".into(),
            tagline: "Request management for Jellyfin/Plex media".into(),
            category: "Media".into(),
            image: "sctx/overseerr".into(),
            tag: "latest".into(),
            icon: "ticket".into(),
            ports: vec![p(5055, 5055)],
            volumes: vec![v("/data/overseerr", "/app/config")],
            env: vec![e("TZ", "UTC", "Timezone")],
            recommended_engine: "podman".into(),
            aliases: vec!["sctx/overseerr".into(), "lscr.io/linuxserver/overseerr".into()],
            compose_yaml: None,
            web_port: Some(5055),
            notes: None,
        },
        CatalogApp {
            id: "paperless".into(),
            name: "Paperless-ngx".into(),
            tagline: "Document management for scanned paperwork".into(),
            category: "Productivity".into(),
            image: "ghcr.io/paperless-ngx/paperless-ngx".into(),
            tag: "latest".into(),
            icon: "file".into(),
            ports: vec![p(8000, 8000)],
            volumes: vec![v("/data/paperless/data", "/usr/src/paperless/data"), v("/data/paperless/media", "/usr/src/paperless/media")],
            env: vec![e_secret("PAPERLESS_SECRET_KEY", "Secret key")],
            recommended_engine: "podman".into(),
            aliases: vec!["ghcr.io/paperless-ngx/paperless-ngx".into()],
            compose_yaml: None,
            web_port: Some(8000),
            notes: None,
        },
    ]
}

fn normalize_repo_key(raw: &str) -> String {
    let s = raw.trim().to_lowercase();
    let without_tag = match (s.rfind('/'), s.rfind(':')) {
        (Some(sl), Some(co)) if co > sl => &s[..co],
        (None, Some(co)) => &s[..co],
        _ => s.as_str(),
    };
    without_tag
        .trim_start_matches("docker.io/")
        .trim_start_matches("registry-1.docker.io/")
        .trim_start_matches("library/")
        .to_string()
}

pub fn find_catalog_match(image: &str) -> Option<CatalogApp> {
    let key = normalize_repo_key(image);
    if key.is_empty() {
        return None;
    }
    catalog().into_iter().find(|app| {
        normalize_repo_key(&app.image) == key
            || app.aliases.iter().any(|a| normalize_repo_key(a) == key)
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImageInspectResult {
    pub image: String,
    pub tag: String,
    pub ports: Vec<PortMapping>,
    pub volumes: Vec<VolumeMapping>,
    pub env: Vec<EnvVar>,
    pub source: String, // "oci" | "catalog" | "readme" | "oci+catalog" | "none"
    #[serde(skip_serializing_if = "Option::is_none")]
    pub template_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub web_port: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
}

/// Split an image reference into `(registry_host, repo_path)` suitable for OCI v2 API calls.
pub fn parse_registry_repo(image: &str) -> (String, String) {
    let trimmed = image.trim();
    let no_tag = match (trimmed.rfind('/'), trimmed.rfind(':')) {
        (Some(sl), Some(co)) if co > sl => &trimmed[..co],
        (None, Some(co)) => &trimmed[..co],
        _ => trimmed,
    };
    let first = no_tag.split('/').next().unwrap_or("");
    let has_registry = no_tag.contains('/') && (first.contains('.') || first.contains(':') || first == "localhost");
    if has_registry {
        let (reg, repo) = no_tag.split_once('/').unwrap_or(("registry-1.docker.io", no_tag));
        if reg == "docker.io" || reg == "index.docker.io" {
            let full = if repo.contains('/') { repo.to_string() } else { format!("library/{repo}") };
            ("registry-1.docker.io".into(), full)
        } else {
            (reg.to_string(), repo.to_string())
        }
    } else if no_tag.contains('/') {
        ("registry-1.docker.io".into(), no_tag.to_string())
    } else {
        ("registry-1.docker.io".into(), format!("library/{no_tag}"))
    }
}

/// Parse `Bearer realm="...",service="...",scope="..."` from `WWW-Authenticate`.
pub fn parse_www_authenticate(header: &str) -> Option<(String, Option<String>, Option<String>)> {
    let rest = header.trim().strip_prefix("Bearer ")?.trim();
    let mut realm = None;
    let mut service = None;
    let mut scope = None;
    for part in rest.split(',') {
        let part = part.trim();
        let Some((k, v)) = part.split_once('=') else { continue };
        let val = v.trim().trim_matches('"').to_string();
        match k.trim() {
            "realm" => realm = Some(val),
            "service" => service = Some(val),
            "scope" => scope = Some(val),
            _ => {}
        }
    }
    Some((realm?, service, scope))
}

fn host_oci_arch() -> &'static str {
    match std::env::consts::ARCH {
        "x86_64" => "amd64",
        "aarch64" => "arm64",
        "arm" => "arm",
        other => other,
    }
}

fn remap_suggested_host_port(container_port: u16) -> u16 {
    match container_port {
        80 => 8080,
        443 => 8443,
        p => p,
    }
}

fn sanitize_slug(raw: &str) -> String {
    let s: String = raw
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' { c } else { '-' })
        .collect();
    let trimmed = s.trim_matches('-');
    if trimmed.is_empty() { "app".into() } else { trimmed.to_string() }
}

fn default_host_volume_path(app_slug: &str, container_path: &str) -> String {
    let leaf = container_path
        .trim_end_matches('/')
        .rsplit('/')
        .next()
        .filter(|s| !s.is_empty())
        .unwrap_or("data");
    let clean_leaf = sanitize_slug(leaf);
    format!("/data/{app_slug}/{clean_leaf}")
}

fn is_user_facing_env_key(key: &str, val: &str) -> bool {
    let k = key.trim();
    if k.is_empty() {
        return false;
    }
    const IGNORE_PREFIXES: [&str; 25] = [
        "PATH", "HOME", "TERM", "LANG", "LC_", "DEBIAN_", "GPG_", "JAVA_",
        "PYTHON", "PIP_", "UV_", "NODE_", "NPM_", "YARN_", "PHP_", "APACHE_",
        "S6_", "LD_", "XDG_", "NVIDIA_", "GOSU_", "TINI_", "OPENSSL_", "RUST_",
        "CARGO_",
    ];
    if IGNORE_PREFIXES.iter().any(|p| k == *p || k.starts_with(p)) {
        return false;
    }
    if k.ends_with("_VERSION") || k.ends_with("_SHA") || k.ends_with("_SHA256") || k.ends_with("_URL") || k.ends_with("_BUILD") {
        return false;
    }
    // Empty default values in OCI config (e.g. `EULA=`) are strong signals of user-configurable vars.
    if val.is_empty() {
        return true;
    }
    matches!(k, "TZ" | "PUID" | "PGID" | "EULA" | "MEMORY")
}

/// Extract suggested ports, volumes, and user-facing env vars from an OCI image config object.
pub fn extract_oci_defaults(app_slug: &str, config: &Value) -> (Vec<PortMapping>, Vec<VolumeMapping>, Vec<EnvVar>) {
    let mut ports = Vec::new();
    if let Some(ep) = config.get("ExposedPorts").and_then(|v| v.as_object()) {
        let mut keys: Vec<&String> = ep.keys().collect();
        keys.sort();
        for raw in keys {
            let (port_s, proto) = match raw.split_once('/') {
                Some((p, pr)) => (p, pr.to_lowercase()),
                None => (raw.as_str(), "tcp".into()),
            };
            if let Ok(cp) = port_s.parse::<u16>() {
                if cp > 0 {
                    let proto_norm = if proto == "udp" { "udp".into() } else { "tcp".into() };
                    ports.push(PortMapping {
                        host: remap_suggested_host_port(cp),
                        container: cp,
                        proto: proto_norm,
                    });
                }
            }
        }
    }

    let mut volumes = Vec::new();
    if let Some(vols) = config.get("Volumes").and_then(|v| v.as_object()) {
        let mut paths: Vec<&String> = vols.keys().collect();
        paths.sort();
        let mut used_host = std::collections::HashSet::new();
        for cp in paths {
            if !cp.starts_with('/') {
                continue;
            }
            let mut host = default_host_volume_path(app_slug, cp);
            if !used_host.insert(host.clone()) {
                host = format!("{host}-{}", volumes.len() + 1);
                used_host.insert(host.clone());
            }
            volumes.push(VolumeMapping {
                host,
                container: cp.clone(),
                mode: None,
            });
        }
    }

    let mut env = Vec::new();
    if let Some(arr) = config.get("Env").and_then(|v| v.as_array()) {
        for item in arr {
            let Some(s) = item.as_str() else { continue };
            let Some((k, v)) = s.split_once('=') else { continue };
            if is_user_facing_env_key(k, v) && !env.iter().any(|e: &EnvVar| e.key == k) {
                env.push(EnvVar {
                    key: k.to_string(),
                    value: v.to_string(),
                    description: if v.is_empty() { "Declared by image (value required or optional)".into() } else { String::new() },
                    required: if v.is_empty() { Some(true) } else { None },
                    generate: None,
                });
            }
        }
    }
    (ports, volumes, env)
}

/// Fallback hint extractor for images whose Dockerfile omits `EXPOSE`/`VOLUME`
/// (e.g. `homeassistant/home-assistant`), scanning README `docker run` / `compose` snippets.
pub fn extract_readme_hints(app_slug: &str, readme: &str) -> (Vec<PortMapping>, Vec<VolumeMapping>) {
    let mut ports: Vec<PortMapping> = Vec::new();
    let mut volumes: Vec<VolumeMapping> = Vec::new();

    // Scan tokens for `-p HOST:CONT`, `--publish HOST:CONT`, `-v HOST:CONT`
    let tokens: Vec<&str> = readme.split_whitespace().collect();
    let mut i = 0;
    while i < tokens.len() {
        let t = tokens[i].trim_matches(|c| c == '"' || c == '\'' || c == '`' || c == ',');
        if (t == "-p" || t == "--publish") && i + 1 < tokens.len() {
            let spec = tokens[i + 1].trim_matches(|c| c == '"' || c == '\'' || c == '`' || c == ',');
            if let Some(pm) = parse_port_spec_hint(spec) {
                if !ports.iter().any(|x| x.container == pm.container && x.proto == pm.proto) {
                    ports.push(pm);
                }
            }
            i += 2;
            continue;
        }
        if (t == "-v" || t == "--volume") && i + 1 < tokens.len() {
            let spec = tokens[i + 1].trim_matches(|c| c == '"' || c == '\'' || c == '`' || c == ',');
            if let Some(vm) = parse_volume_spec_hint(app_slug, spec) {
                if !volumes.iter().any(|x| x.container == vm.container) {
                    volumes.push(vm);
                }
            }
            i += 2;
            continue;
        }
        i += 1;
    }

    // Also scan YAML-style `- 8123:8123` or `8123:8123` port mentions if still empty
    if ports.is_empty() {
        for line in readme.lines() {
            let l = line.trim().trim_start_matches('-').trim().trim_matches(|c| c == '"' || c == '\'');
            if let Some(pm) = parse_port_spec_hint(l) {
                if !ports.iter().any(|x| x.container == pm.container && x.proto == pm.proto) {
                    ports.push(pm);
                    if ports.len() >= 3 { break; }
                }
            }
        }
    }
    (ports, volumes)
}

fn parse_port_spec_hint(spec: &str) -> Option<PortMapping> {
    let cleaned = spec.trim();
    let (body, proto) = match cleaned.split_once('/') {
        Some((b, pr)) if pr.eq_ignore_ascii_case("tcp") || pr.eq_ignore_ascii_case("udp") => (b, pr.to_lowercase()),
        Some(_) => return None,
        None => (cleaned, "tcp".into()),
    };
    let parts: Vec<&str> = body.split(':').collect();
    let (h_str, c_str) = match parts.as_slice() {
        [h, c] => (*h, *c),
        [_, h, c] => (*h, *c),
        _ => return None,
    };
    let host: u16 = h_str.parse().ok()?;
    let container: u16 = c_str.parse().ok()?;
    if host == 0 || container == 0 {
        return None;
    }
    Some(PortMapping { host: remap_suggested_host_port(host), container, proto })
}

fn parse_volume_spec_hint(app_slug: &str, spec: &str) -> Option<VolumeMapping> {
    let parts: Vec<&str> = spec.split(':').collect();
    if parts.len() < 2 {
        return None;
    }
    let raw_host = parts[0].trim();
    let container = parts[1].trim();
    if !container.starts_with('/') || container.len() < 2 || container == "/etc/localtime" || container.contains('$') || container.contains('<') {
        return None;
    }
    // Skip host sockets or clearly placeholder-less bad tokens
    if raw_host.ends_with(".sock") || container.ends_with(".sock") {
        return None;
    }
    Some(VolumeMapping {
        host: default_host_volume_path(app_slug, container),
        container: container.to_string(),
        mode: None,
    })
}

fn infer_web_port(ports: &[PortMapping]) -> Option<u16> {
    // Prefer standard HTTP/HTTPS/UI TCP ports; skip non-HTTP protocols like Minecraft 25565, DNS 53, DB 5432/3306/6379.
    const NON_WEB: [u16; 9] = [22, 53, 3306, 5432, 6379, 22000, 25565, 27017, 19132];
    ports.iter()
        .find(|p| p.proto == "tcp" && !NON_WEB.contains(&p.container) && !NON_WEB.contains(&p.host))
        .map(|p| p.host)
}

async fn fetch_oci_config_blob(http: &reqwest::Client, image: &str, tag: &str) -> Option<Value> {
    let (registry, repo) = parse_registry_repo(image);
    let manifest_url = format!("https://{registry}/v2/{repo}/manifests/{tag}");
    const ACCEPT_INDEX: &str = "application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json";
    const ACCEPT_MANIFEST: &str = "application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json";

    let resp = http.get(&manifest_url).header("Accept", ACCEPT_INDEX).send().await.ok()?;
    let mut token: Option<String> = None;
    let manifest_resp = if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        let auth_hdr = resp.headers().get("www-authenticate")?.to_str().ok()?.to_string();
        let (realm, service, scope) = parse_www_authenticate(&auth_hdr)?;
        let mut tok_url = realm;
        let mut sep = if tok_url.contains('?') { '&' } else { '?' };
        if let Some(svc) = service {
            tok_url.push(sep);
            tok_url.push_str(&format!("service={svc}"));
            sep = '&';
        }
        if let Some(sc) = scope {
            tok_url.push(sep);
            tok_url.push_str(&format!("scope={sc}"));
        }
        let tok_json: Value = http.get(&tok_url).send().await.ok()?.json().await.ok()?;
        let t = tok_json.get("token").or_else(|| tok_json.get("access_token"))?.as_str()?.to_string();
        token = Some(t.clone());
        http.get(&manifest_url)
            .header("Accept", ACCEPT_INDEX)
            .bearer_auth(&t)
            .send()
            .await
            .ok()?
    } else {
        resp
    };

    if !manifest_resp.status().is_success() {
        return None;
    }
    let mut manifest: Value = manifest_resp.json().await.ok()?;
    if let Some(list) = manifest.get("manifests").and_then(|v| v.as_array()) {
        let want_arch = host_oci_arch();
        let chosen = list.iter().find(|m| {
            m.get("platform").and_then(|p| p.get("os")).and_then(|x| x.as_str()) == Some("linux")
                && m.get("platform").and_then(|p| p.get("architecture")).and_then(|x| x.as_str()) == Some(want_arch)
        }).or_else(|| {
            list.iter().find(|m| {
                m.get("platform").and_then(|p| p.get("os")).and_then(|x| x.as_str()) == Some("linux")
            })
        }).or_else(|| list.first())?;
        let digest = chosen.get("digest")?.as_str()?;
        let child_url = format!("https://{registry}/v2/{repo}/manifests/{digest}");
        let mut req = http.get(&child_url).header("Accept", ACCEPT_MANIFEST);
        if let Some(t) = &token {
            req = req.bearer_auth(t);
        }
        let child_resp = req.send().await.ok()?;
        if !child_resp.status().is_success() {
            return None;
        }
        manifest = child_resp.json().await.ok()?;
    }

    let cfg_digest = manifest.get("config")?.get("digest")?.as_str()?;
    let blob_url = format!("https://{registry}/v2/{repo}/blobs/{cfg_digest}");
    let mut req = http.get(&blob_url);
    if let Some(t) = &token {
        req = req.bearer_auth(t);
    }
    let blob_resp = req.send().await.ok()?;
    if !blob_resp.status().is_success() {
        return None;
    }
    let blob: Value = blob_resp.json().await.ok()?;
    blob.get("config").cloned()
}

pub async fn inspect_image(http: &reqwest::Client, image: &str, tag: &str) -> ImageInspectResult {
    let clean_tag = if tag.trim().is_empty() { "latest" } else { tag.trim() };
    let slug = sanitize_slug(image.rsplit('/').next().unwrap_or("app").split(':').next().unwrap_or("app"));
    let cat_match = find_catalog_match(image);

    let oci_cfg = fetch_oci_config_blob(http, image, clean_tag).await;
    let (mut ports, mut volumes, mut env) = match &oci_cfg {
        Some(cfg) => extract_oci_defaults(&slug, cfg),
        None => (Vec::new(), Vec::new(), Vec::new()),
    };
    let mut sources: Vec<&str> = Vec::new();
    if oci_cfg.is_some() && (!ports.is_empty() || !volumes.is_empty() || !env.is_empty()) {
        sources.push("oci");
    }

    let mut template_id = None;
    let mut notes = None;
    let mut web_port = None;

    if let Some(app) = cat_match {
        template_id = Some(app.id.clone());
        notes = app.notes.clone();
        web_port = app.web_port;
        // Curated catalog overrides/supplements ports, volumes, and required env defaults (like EULA=TRUE)
        if !app.ports.is_empty() {
            ports = app.ports;
        }
        if !app.volumes.is_empty() {
            volumes = app.volumes;
        }
        for ce in app.env {
            if let Some(existing) = env.iter_mut().find(|x| x.key == ce.key) {
                if existing.value.is_empty() && !ce.value.is_empty() {
                    existing.value = ce.value;
                }
                if existing.description.is_empty() {
                    existing.description = ce.description;
                }
                if ce.required.is_some() {
                    existing.required = ce.required;
                }
                if ce.generate.is_some() {
                    existing.generate = ce.generate;
                }
            } else {
                env.push(ce);
            }
        }
        sources.push("catalog");
    } else if ports.is_empty() || volumes.is_empty() {
        // Fallback: if this is a Docker Hub image without EXPOSE/VOLUME in OCI config, scan its README
        let (reg, repo) = parse_registry_repo(image);
        if reg == "registry-1.docker.io" {
            let url = format!("https://hub.docker.com/v2/repositories/{repo}/");
            if let Ok(resp) = http.get(&url).send().await {
                if resp.status().is_success() {
                    if let Ok(v) = resp.json::<Value>().await {
                        if let Some(readme) = v.get("full_description").and_then(|x| x.as_str()) {
                            let (rp, rv) = extract_readme_hints(&slug, readme);
                            let mut used_readme = false;
                            if ports.is_empty() && !rp.is_empty() {
                                ports = rp;
                                used_readme = true;
                            }
                            if volumes.is_empty() && !rv.is_empty() {
                                volumes = rv;
                                used_readme = true;
                            }
                            if used_readme {
                                sources.push("readme");
                            }
                        }
                    }
                }
            }
        }
    }

    if web_port.is_none() {
        web_port = infer_web_port(&ports);
    }

    ImageInspectResult {
        image: image.to_string(),
        tag: clean_tag.to_string(),
        ports,
        volumes,
        env,
        source: if sources.is_empty() { "none".into() } else { sources.join("+") },
        template_id,
        web_port,
        notes,
    }
}

/// List tags from any OCI v2 registry (e.g. `ghcr.io/owner/pkg`, `lscr.io/...`, `quay.io/...`)
/// using the standard `WWW-Authenticate: Bearer` challenge flow.
pub async fn fetch_oci_tags(http: &reqwest::Client, image: &str) -> Vec<String> {
    let (registry, repo) = parse_registry_repo(image);
    let url = format!("https://{registry}/v2/{repo}/tags/list?n=100");
    let Ok(resp) = http.get(&url).send().await else { return Vec::new() };
    let tags_resp = if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        let Some(auth_hdr) = resp.headers().get("www-authenticate").and_then(|h| h.to_str().ok()).map(str::to_string) else {
            return Vec::new();
        };
        let Some((realm, service, scope)) = parse_www_authenticate(&auth_hdr) else {
            return Vec::new();
        };
        let mut tok_url = realm;
        let mut sep = if tok_url.contains('?') { '&' } else { '?' };
        if let Some(svc) = service {
            tok_url.push(sep);
            tok_url.push_str(&format!("service={svc}"));
            sep = '&';
        }
        if let Some(sc) = scope {
            tok_url.push(sep);
            tok_url.push_str(&format!("scope={sc}"));
        }
        let Ok(tok_resp) = http.get(&tok_url).send().await else { return Vec::new() };
        let Ok(tok_json) = tok_resp.json::<Value>().await else { return Vec::new() };
        let Some(t) = tok_json.get("token").or_else(|| tok_json.get("access_token")).and_then(|x| x.as_str()) else {
            return Vec::new();
        };
        match http.get(&url).bearer_auth(t).send().await {
            Ok(r) => r,
            Err(_) => return Vec::new(),
        }
    } else {
        resp
    };
    if !tags_resp.status().is_success() {
        return Vec::new();
    }
    let Ok(v) = tags_resp.json::<Value>().await else { return Vec::new() };
    let mut tags: Vec<String> = v
        .get("tags")
        .and_then(|x| x.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|x| x.as_str())
                .filter(|t| !t.ends_with(".sig") && !t.ends_with(".att") && !t.ends_with(".sbom") && !t.starts_with("sha256-"))
                .map(|s| s.to_string())
                .collect()
        })
        .unwrap_or_default();
    // Keep `latest` (and `release`/`stable`) at the top, with newest semver-like tags next.
    tags.reverse();
    for pinned in ["stable", "release", "latest"] {
        if let Some(pos) = tags.iter().position(|t| t == pinned) {
            let item = tags.remove(pos);
            tags.insert(0, item);
        }
    }
    tags.truncate(50);
    tags
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GitHubResolveResult {
    pub name: String,
    pub image: String,
    pub tag: String,
    pub description: String,
    pub ports: Vec<PortMapping>,
    pub volumes: Vec<VolumeMapping>,
    pub env: Vec<EnvVar>,
    pub restart_policy: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub compose_yaml: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub web_port: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub readme: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source_url: Option<String>,
    pub source_kind: String, // "github-compose" | "github-stack" | "github-ghcr" | "github-readme" | "oci-image"
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
}

#[derive(Debug, PartialEq)]
enum ParsedSourceInput {
    GitHubRepo { owner: String, repo: String, branch: Option<String>, subpath: Option<String> },
    GitHubPackage { owner: String, repo: Option<String>, package: String },
    RawComposeUrl { url: String, owner: Option<String>, repo: Option<String>, branch: Option<String> },
    WebsiteUrl(String),
    ImageRef(String),
}

fn is_safe_public_url(raw: &str) -> bool {
    let Ok(parsed) = url::Url::parse(raw) else { return false };
    if parsed.scheme() != "https" && parsed.scheme() != "http" {
        return false;
    }
    let Some(host) = parsed.host_str() else { return false };
    let lower = host.to_lowercase();
    if lower == "localhost" || lower.ends_with(".local") || lower.ends_with(".internal") || lower.ends_with(".ts.net") {
        return false;
    }
    if let Ok(ip) = lower.trim_matches(|c| c == '[' || c == ']').parse::<std::net::IpAddr>() {
        match ip {
            std::net::IpAddr::V4(v4) => {
                if v4.is_loopback() || v4.is_private() || v4.is_link_local() || v4.is_unspecified() {
                    return false;
                }
                // Block CGNAT / Tailscale 100.64.0.0/10
                let oct = v4.octets();
                if oct[0] == 100 && (oct[1] & 0b1100_0000) == 64 {
                    return false;
                }
            }
            std::net::IpAddr::V6(v6) => {
                if v6.is_loopback() || v6.is_unspecified() || (v6.segments()[0] & 0xfe00) == 0xfc00 || (v6.segments()[0] & 0xffc0) == 0xfe80 {
                    return false;
                }
            }
        }
    }
    true
}

fn clean_input_url(raw: &str) -> String {
    let mut s = raw.trim().trim_matches(|c| c == '"' || c == '\'' || c == '`').trim().to_string();
    for prefix in ["docker pull ", "podman pull ", "docker run "] {
        if let Some(rest) = s.strip_prefix(prefix) {
            s = rest.trim().to_string();
            break;
        }
    }
    s
}

fn parse_source_input(raw: &str) -> ParsedSourceInput {
    let cleaned = clean_input_url(raw);
    let with_scheme = if cleaned.starts_with("github.com/") || cleaned.starts_with("www.github.com/") || cleaned.starts_with("raw.githubusercontent.com/") {
        format!("https://{cleaned}")
    } else {
        cleaned.clone()
    };

    if let Ok(parsed) = url::Url::parse(&with_scheme) {
        if parsed.scheme() == "http" || parsed.scheme() == "https" {
            let host = parsed.host_str().unwrap_or("").to_lowercase();
            let segs: Vec<&str> = parsed.path().split('/').filter(|s| !s.is_empty()).collect();

            if host == "raw.githubusercontent.com" && segs.len() >= 4 {
                let owner = segs[0].to_string();
                let repo = segs[1].to_string();
                let branch = if segs.len() >= 6 && segs[2] == "refs" && segs[3] == "heads" {
                    segs[4].to_string()
                } else {
                    segs[2].to_string()
                };
                return ParsedSourceInput::RawComposeUrl {
                    url: with_scheme,
                    owner: Some(owner),
                    repo: Some(repo),
                    branch: Some(branch),
                };
            }

            if host == "github.com" || host == "www.github.com" {
                // github.com/users/<owner>/packages/container/package/<pkg>
                // github.com/orgs/<org>/packages/container/package/<pkg>
                if segs.len() >= 6 && (segs[0] == "users" || segs[0] == "orgs") && segs[2] == "packages" && segs[3] == "container" {
                    let pkg = segs[5..].join("/").replace("%2F", "/").replace("%2f", "/");
                    return ParsedSourceInput::GitHubPackage {
                        owner: segs[1].to_string(),
                        repo: None,
                        package: pkg,
                    };
                }
                if segs.len() >= 2 {
                    let owner = segs[0].to_string();
                    let repo = segs[1].trim_end_matches(".git").to_string();
                    // github.com/<owner>/<repo>/pkgs/container/<pkg>
                    if segs.len() >= 5 && segs[2] == "pkgs" && segs[3] == "container" {
                        let pkg = segs[4..].join("/").replace("%2F", "/").replace("%2f", "/");
                        return ParsedSourceInput::GitHubPackage { owner, repo: Some(repo), package: pkg };
                    }
                    // github.com/<owner>/<repo>/blob/<branch>/<file.yml|yaml>
                    if segs.len() >= 5 && segs[2] == "blob" {
                        let branch = segs[3].to_string();
                        let file_path = segs[4..].join("/");
                        if file_path.ends_with(".yml") || file_path.ends_with(".yaml") {
                            let raw_url = format!("https://raw.githubusercontent.com/{owner}/{repo}/{branch}/{file_path}");
                            return ParsedSourceInput::RawComposeUrl {
                                url: raw_url,
                                owner: Some(owner),
                                repo: Some(repo),
                                branch: Some(branch),
                            };
                        }
                    }
                    // github.com/<owner>/<repo>/tree/<branch>[/<subpath>]
                    if segs.len() >= 4 && segs[2] == "tree" {
                        let branch = Some(segs[3].to_string());
                        let subpath = if segs.len() > 4 { Some(segs[4..].join("/")) } else { None };
                        return ParsedSourceInput::GitHubRepo { owner, repo, branch, subpath };
                    }
                    return ParsedSourceInput::GitHubRepo { owner, repo, branch: None, subpath: None };
                }
            }

            // Direct compose YAML URL on another public host
            if parsed.path().ends_with(".yml") || parsed.path().ends_with(".yaml") {
                return ParsedSourceInput::RawComposeUrl { url: with_scheme, owner: None, repo: None, branch: None };
            }

            return ParsedSourceInput::WebsiteUrl(with_scheme);
        }
    }

    ParsedSourceInput::ImageRef(cleaned)
}

/// Extract the primary `https://github.com/<owner>/<repo>` link from a project's HTML page.
pub fn extract_github_repo_from_html(html: &str) -> Option<(String, String)> {
    let mut counts: std::collections::HashMap<(String, String), usize> = std::collections::HashMap::new();
    let needle = "github.com/";
    let mut rest = html;
    while let Some(pos) = rest.find(needle) {
        rest = &rest[pos + needle.len()..];
        let end = rest
            .find(|c: char| matches!(c, '"' | '\'' | '<' | '>' | ' ' | '\n' | '\r' | '\t' | ')' | ']' | '?' | '#'))
            .unwrap_or(rest.len());
        let path = &rest[..end];
        let segs: Vec<&str> = path.split('/').filter(|s| !s.is_empty()).collect();
        if segs.len() >= 2 {
            let owner = segs[0];
            let repo = segs[1].trim_end_matches(".git");
            let bad_owner = matches!(
                owner.to_lowercase().as_str(),
                "features" | "sponsors" | "marketplace" | "topics" | "orgs" | "users" | "about" | "pricing" | "login" | "join" | "settings" | "site"
            );
            let valid = !bad_owner
                && owner.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
                && !repo.is_empty()
                && repo.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.');
            if valid {
                // Weight bare repo links higher than deep release/file links.
                let weight = if segs.len() == 2 { 5 } else { 1 };
                *counts.entry((owner.to_string(), repo.to_string())).or_insert(0) += weight;
            }
        }
    }
    counts.into_iter().max_by_key(|(_, w)| *w).map(|(k, _)| k)
}

/// Extract `${VAR}` / `${VAR:-default}` variables referenced in a Compose YAML file.
fn extract_compose_env_placeholders(yaml: &str, defaults: &std::collections::HashMap<String, String>) -> Vec<EnvVar> {
    let mut vars: Vec<EnvVar> = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let bytes = yaml.as_bytes();
    let mut i = 0usize;
    while i + 2 < bytes.len() {
        if bytes[i] == b'$' && bytes[i + 1] == b'{' {
            if let Some(rel_end) = yaml[i + 2..].find('}') {
                let expr = &yaml[i + 2..i + 2 + rel_end];
                let (key, def) = if let Some((k, d)) = expr.split_once(":-") {
                    (k.trim(), d.to_string())
                } else if let Some((k, d)) = expr.split_once('-') {
                    (k.trim(), d.to_string())
                } else if let Some((k, _)) = expr.split_once(":?") {
                    (k.trim(), String::new())
                } else {
                    (expr.trim(), String::new())
                };
                if !key.is_empty() && key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') && seen.insert(key.to_string()) {
                    let val = defaults.get(key).cloned().filter(|v| !v.is_empty()).unwrap_or(def);
                    let upper = key.to_uppercase();
                    let is_secret = val.is_empty() && (upper.contains("PASSWORD") || upper.contains("SECRET") || upper.contains("TOKEN") || upper.ends_with("_KEY"));
                    vars.push(EnvVar {
                        key: key.to_string(),
                        value: val,
                        description: if is_secret { "Auto-generated secret".into() } else { String::new() },
                        required: Some(true),
                        generate: if is_secret { Some("secret".into()) } else { None },
                    });
                }
                i = i + 2 + rel_end + 1;
                continue;
            }
        }
        i += 1;
    }
    // Include any extra defaults from .env.example that weren't in ${...}
    for (k, v) in defaults {
        if seen.insert(k.clone()) {
            let upper = k.to_uppercase();
            let is_secret = v.is_empty() && (upper.contains("PASSWORD") || upper.contains("SECRET"));
            vars.push(EnvVar {
                key: k.clone(),
                value: v.clone(),
                description: String::new(),
                required: None,
                generate: if is_secret { Some("secret".into()) } else { None },
            });
        }
    }
    vars
}

fn split_image_and_tag(raw: &str) -> (String, String) {
    let trimmed = raw.trim();
    let last_slash = trimmed.rfind('/');
    let last_colon = trimmed.rfind(':');
    if let Some(c) = last_colon {
        if last_slash.map(|s| c > s).unwrap_or(true) {
            let repo = trimmed[..c].to_string();
            let tag = trimmed[c + 1..].to_string();
            return (repo, if tag.is_empty() { "latest".into() } else { tag });
        }
    }
    (trimmed.to_string(), "latest".into())
}

fn parse_single_service_compose(
    yaml: &str,
    fallback_name: &str,
    fallback_image: Option<&str>,
    env_defaults: &std::collections::HashMap<String, String>,
) -> Option<(String, String, String, Vec<PortMapping>, Vec<VolumeMapping>, Vec<EnvVar>, String)> {
    let expanded = if env_defaults.is_empty() {
        yaml.to_string()
    } else {
        crate::compose::interpolate_env(yaml, env_defaults)
    };
    let doc: serde_yaml::Value = serde_yaml::from_str(&expanded).ok()?;
    let services = doc.get("services")?.as_mapping()?;
    if services.len() != 1 {
        return None;
    }
    let (svc_key, svc_val) = services.iter().next()?;
    let name = svc_val
        .get("container_name")
        .and_then(|v| v.as_str())
        .or_else(|| svc_key.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(fallback_name)
        .to_string();

    let raw_image = svc_val
        .get("image")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or(fallback_image)?;
    // Expand simple `${VAR:-default}` inside image tag if still unexpanded
    let resolved_image = if raw_image.contains("${") {
        crate::compose::interpolate_env(raw_image, env_defaults)
    } else {
        raw_image.to_string()
    };
    let (repo, tag) = split_image_and_tag(&resolved_image);

    let mut ports = Vec::new();
    if let Some(seq) = svc_val.get("ports").and_then(|v| v.as_sequence()) {
        for p in seq {
            if let Some(ps) = p.as_str() {
                if let Some(pm) = parse_port_spec_hint(ps) {
                    ports.push(pm);
                }
            } else if let Some(pm) = p.as_mapping() {
                let target = pm.get("target").and_then(|x| x.as_u64());
                let published = pm.get("published").and_then(|x| x.as_u64().or_else(|| x.as_str()?.parse().ok()));
                let proto = pm.get("protocol").and_then(|x| x.as_str()).unwrap_or("tcp").to_lowercase();
                if let (Some(h), Some(c)) = (published, target) {
                    if h > 0 && h <= 65535 && c > 0 && c <= 65535 {
                        ports.push(PortMapping { host: h as u16, container: c as u16, proto });
                    }
                }
            }
        }
    }

    let mut volumes = Vec::new();
    if let Some(seq) = svc_val.get("volumes").and_then(|v| v.as_sequence()) {
        for v in seq {
            if let Some(vs) = v.as_str() {
                let parts: Vec<&str> = vs.trim().split(':').collect();
                if parts.len() >= 2 {
                    let host_raw = parts[0].trim();
                    let container = parts[1].trim();
                    let mode = if parts.len() >= 3 && !parts[2].trim().is_empty() {
                        Some(parts[2..].join(":"))
                    } else {
                        None
                    };
                    if !host_raw.is_empty() && !container.is_empty() {
                        let host = if host_raw.starts_with("./") || host_raw == "." {
                            let leaf = host_raw.trim_start_matches("./").trim_matches('/');
                            let slug = sanitize_slug(&name);
                            if leaf.is_empty() { format!("/data/{slug}") } else { format!("/data/{slug}/{leaf}") }
                        } else {
                            host_raw.to_string()
                        };
                        volumes.push(VolumeMapping { host, container: container.to_string(), mode });
                    }
                }
            } else if let Some(vm) = v.as_mapping() {
                let src = vm.get("source").and_then(|x| x.as_str()).unwrap_or("").trim();
                let tgt = vm.get("target").and_then(|x| x.as_str()).unwrap_or("").trim();
                let ro = vm.get("read_only").and_then(|x| x.as_bool()).unwrap_or(false);
                if !src.is_empty() && !tgt.is_empty() {
                    volumes.push(VolumeMapping {
                        host: src.to_string(),
                        container: tgt.to_string(),
                        mode: if ro { Some("ro".into()) } else { None },
                    });
                }
            }
        }
    }

    let mut env = Vec::new();
    if let Some(ev) = svc_val.get("environment") {
        if let Some(map) = ev.as_mapping() {
            for (k, val) in map {
                if let Some(ks) = k.as_str() {
                    let vs = match val {
                        serde_yaml::Value::String(s) => s.clone(),
                        serde_yaml::Value::Bool(b) => b.to_string(),
                        serde_yaml::Value::Number(n) => n.to_string(),
                        serde_yaml::Value::Null => String::new(),
                        other => serde_yaml::to_string(other).unwrap_or_default().trim().to_string(),
                    };
                    env.push(EnvVar { key: ks.to_string(), value: vs, description: String::new(), required: None, generate: None });
                }
            }
        } else if let Some(seq) = ev.as_sequence() {
            for item in seq {
                if let Some(s) = item.as_str() {
                    if let Some((k, v)) = s.split_once('=') {
                        env.push(EnvVar { key: k.trim().to_string(), value: v.to_string(), description: String::new(), required: None, generate: None });
                    } else if !s.trim().is_empty() {
                        env.push(EnvVar { key: s.trim().to_string(), value: String::new(), description: String::new(), required: None, generate: None });
                    }
                }
            }
        }
    }

    let restart = svc_val
        .get("restart")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("unless-stopped")
        .to_string();

    Some((sanitize_slug(&name), repo, tag, ports, volumes, env, restart))
}

fn extract_image_from_readme(readme: &str) -> Option<String> {
    for token in readme.split_whitespace() {
        let t = token.trim_matches(|c| matches!(c, '"' | '\'' | '`' | ',' | ')' | '(' | ';'));
        if t.starts_with("ghcr.io/") || t.starts_with("lscr.io/") || t.starts_with("quay.io/") {
            if t.matches('/').count() >= 2 && !t.contains('{') && !t.contains('<') {
                return Some(t.to_string());
            }
        }
    }
    None
}

async fn fetch_text_bounded(http: &reqwest::Client, url: &str, max_bytes: usize) -> Option<String> {
    let resp = http.get(url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let bytes = resp.bytes().await.ok()?;
    let slice = if bytes.len() > max_bytes { &bytes[..max_bytes] } else { &bytes[..] };
    Some(String::from_utf8_lossy(slice).into_owned())
}

/// Resolve a pasted GitHub repo URL, GHCR package URL, raw Compose URL, project website URL,
/// or OCI image reference into a ready-to-configure DeployWizard seed.
pub async fn resolve_github_source(http: &reqwest::Client, raw: &str) -> Result<GitHubResolveResult, String> {
    let mut parsed = parse_source_input(raw);

    // If a public project website (e.g. https://opensync.pskv.cc/) was pasted,
    // follow its primary GitHub repository link.
    if let ParsedSourceInput::WebsiteUrl(site_url) = parsed {
        if !is_safe_public_url(&site_url) {
            return Err("Refusing to fetch private or loopback URL".into());
        }
        let html = fetch_text_bounded(http, &site_url, 256 * 1024)
            .await
            .ok_or_else(|| format!("Could not fetch {site_url}"))?;
        let (owner, repo) = extract_github_repo_from_html(&html)
            .ok_or_else(|| format!("No GitHub repository link found on {site_url}"))?;
        parsed = ParsedSourceInput::GitHubRepo { owner, repo, branch: None, subpath: None };
    }

    match parsed {
        ParsedSourceInput::ImageRef(img) => {
            if img.is_empty() {
                return Err("Please enter a GitHub link or container image".into());
            }
            let (repo, tag) = split_image_and_tag(&img);
            let slug = sanitize_slug(repo.rsplit('/').next().unwrap_or("app"));
            let inspected = inspect_image(http, &repo, &tag).await;
            Ok(GitHubResolveResult {
                name: slug,
                image: repo,
                tag,
                description: format!("OCI container image ({})", inspected.source),
                ports: inspected.ports,
                volumes: inspected.volumes,
                env: inspected.env,
                restart_policy: "unless-stopped".into(),
                compose_yaml: None,
                web_port: inspected.web_port,
                readme: None,
                source_url: None,
                source_kind: "oci-image".into(),
                notes: inspected.notes,
            })
        }
        ParsedSourceInput::GitHubPackage { owner, repo, package } => {
            let ghcr_repo = format!("ghcr.io/{}/{}", owner.to_lowercase(), package.to_lowercase());
            let slug = sanitize_slug(package.rsplit('/').next().unwrap_or(&package));
            let inspected = inspect_image(http, &ghcr_repo, "latest").await;
            let mut description = format!("GitHub Container Registry package ({owner}/{package})");
            let mut readme = None;
            let source_url = Some(match &repo {
                Some(r) => format!("https://github.com/{owner}/{r}"),
                None => format!("https://github.com/{owner}"),
            });
            if let Some(r) = &repo {
                if let Ok(meta) = http.get(format!("https://api.github.com/repos/{owner}/{r}")).send().await {
                    if let Ok(v) = meta.json::<Value>().await {
                        if let Some(d) = v.get("description").and_then(|x| x.as_str()).filter(|s| !s.is_empty()) {
                            description = d.to_string();
                        }
                        let br = v.get("default_branch").and_then(|x| x.as_str()).unwrap_or("main");
                        readme = fetch_text_bounded(http, &format!("https://raw.githubusercontent.com/{owner}/{r}/{br}/README.md"), 128 * 1024).await;
                    }
                }
            }
            Ok(GitHubResolveResult {
                name: slug,
                image: ghcr_repo,
                tag: "latest".into(),
                description,
                ports: inspected.ports,
                volumes: inspected.volumes,
                env: inspected.env,
                restart_policy: "unless-stopped".into(),
                compose_yaml: None,
                web_port: inspected.web_port,
                readme,
                source_url,
                source_kind: "github-ghcr".into(),
                notes: inspected.notes,
            })
        }
        ParsedSourceInput::RawComposeUrl { url, owner, repo, branch } => {
            if !is_safe_public_url(&url) {
                return Err("Refusing to fetch private or loopback URL".into());
            }
            let yaml = fetch_text_bounded(http, &url, 256 * 1024)
                .await
                .ok_or_else(|| format!("Could not fetch compose file from {url}"))?;
            let fallback_name = repo.as_deref().unwrap_or("stack");
            let env_defaults = if let (Some(o), Some(r), Some(b)) = (&owner, &repo, &branch) {
                let ex = fetch_text_bounded(http, &format!("https://raw.githubusercontent.com/{o}/{r}/{b}/.env.example"), 32 * 1024).await;
                ex.map(|s| crate::compose::parse_env_content(&s)).unwrap_or_default()
            } else {
                std::collections::HashMap::new()
            };
            let readme = if let (Some(o), Some(r), Some(b)) = (&owner, &repo, &branch) {
                fetch_text_bounded(http, &format!("https://raw.githubusercontent.com/{o}/{r}/{b}/README.md"), 128 * 1024).await
            } else {
                None
            };
            let source_url = match (&owner, &repo) {
                (Some(o), Some(r)) => Some(format!("https://github.com/{o}/{r}")),
                _ => Some(url.clone()),
            };
            resolve_from_compose_yaml(http, &yaml, fallback_name, owner.as_deref(), repo.as_deref(), &env_defaults, None, readme, source_url).await
        }
        ParsedSourceInput::GitHubRepo { owner, repo, branch, subpath } => {
            let repo_url = format!("https://github.com/{owner}/{repo}");
            let mut default_branch = branch.unwrap_or_else(|| "main".into());
            let mut description = format!("GitHub repository {owner}/{repo}");
            if let Ok(resp) = http.get(format!("https://api.github.com/repos/{owner}/{repo}")).send().await {
                if resp.status().is_success() {
                    if let Ok(v) = resp.json::<Value>().await {
                        if let Some(br) = v.get("default_branch").and_then(|x| x.as_str()).filter(|s| !s.is_empty()) {
                            default_branch = br.to_string();
                        }
                        if let Some(desc) = v.get("description").and_then(|x| x.as_str()).filter(|s| !s.is_empty()) {
                            description = desc.to_string();
                        }
                    }
                }
            }

            let prefix = match subpath.as_deref().map(|s| s.trim_matches('/')).filter(|s| !s.is_empty()) {
                Some(p) => format!("{p}/"),
                None => String::new(),
            };
            let raw_base = format!("https://raw.githubusercontent.com/{owner}/{repo}/{default_branch}");
            let u_c1 = format!("{raw_base}/{prefix}docker-compose.yml");
            let u_c2 = format!("{raw_base}/{prefix}compose.yaml");
            let u_c3 = format!("{raw_base}/{prefix}compose.yml");
            let u_c4 = format!("{raw_base}/{prefix}docker-compose.yaml");
            let u_rm = format!("{raw_base}/README.md");
            let u_env = format!("{raw_base}/{prefix}.env.example");
            let (c1, c2, c3, c4, readme, env_ex) = tokio::join!(
                fetch_text_bounded(http, &u_c1, 256 * 1024),
                fetch_text_bounded(http, &u_c2, 256 * 1024),
                fetch_text_bounded(http, &u_c3, 256 * 1024),
                fetch_text_bounded(http, &u_c4, 256 * 1024),
                fetch_text_bounded(http, &u_rm, 128 * 1024),
                fetch_text_bounded(http, &u_env, 32 * 1024),
            );
            let compose_found = c1.or(c2).or(c3).or(c4);
            let env_defaults = env_ex.map(|s| crate::compose::parse_env_content(&s)).unwrap_or_default();

            if let Some(yaml) = compose_found {
                if let Ok(res) = resolve_from_compose_yaml(
                    http,
                    &yaml,
                    &repo,
                    Some(&owner),
                    Some(&repo),
                    &env_defaults,
                    Some(description.clone()),
                    readme.clone(),
                    Some(repo_url.clone()),
                ).await {
                    return Ok(res);
                }
            }

            // Fallback 1: check ghcr.io/<owner>/<repo>:latest directly
            let ghcr_cand = format!("ghcr.io/{}/{}", owner.to_lowercase(), repo.to_lowercase());
            if fetch_oci_config_blob(http, &ghcr_cand, "latest").await.is_some() {
                let mut inspected = inspect_image(http, &ghcr_cand, "latest").await;
                if let Some(rm) = &readme {
                    let (rp, rv) = extract_readme_hints(&sanitize_slug(&repo), rm);
                    if inspected.ports.is_empty() { inspected.ports = rp; }
                    if inspected.volumes.is_empty() { inspected.volumes = rv; }
                }
                let web_port = inspected.web_port.or_else(|| infer_web_port(&inspected.ports));
                return Ok(GitHubResolveResult {
                    name: sanitize_slug(&repo),
                    image: ghcr_cand,
                    tag: "latest".into(),
                    description,
                    ports: inspected.ports,
                    volumes: inspected.volumes,
                    env: inspected.env,
                    restart_policy: "unless-stopped".into(),
                    compose_yaml: None,
                    web_port,
                    readme,
                    source_url: Some(repo_url),
                    source_kind: "github-ghcr".into(),
                    notes: Some("Resolved published GHCR package for this repository.".into()),
                });
            }

            // Fallback 2: scan README.md for ghcr.io / lscr.io / quay.io image ref
            if let Some(rm) = &readme {
                if let Some(img_ref) = extract_image_from_readme(rm) {
                    let (img_repo, img_tag) = split_image_and_tag(&img_ref);
                    let mut inspected = inspect_image(http, &img_repo, &img_tag).await;
                    let (rp, rv) = extract_readme_hints(&sanitize_slug(&repo), rm);
                    if inspected.ports.is_empty() { inspected.ports = rp; }
                    if inspected.volumes.is_empty() { inspected.volumes = rv; }
                    let web_port = inspected.web_port.or_else(|| infer_web_port(&inspected.ports));
                    return Ok(GitHubResolveResult {
                        name: sanitize_slug(&repo),
                        image: img_repo,
                        tag: img_tag,
                        description,
                        ports: inspected.ports,
                        volumes: inspected.volumes,
                        env: inspected.env,
                        restart_policy: "unless-stopped".into(),
                        compose_yaml: None,
                        web_port,
                        readme,
                        source_url: Some(repo_url),
                        source_kind: "github-readme".into(),
                        notes: Some("Extracted image and defaults from repository README.".into()),
                    });
                }
            }

            Err(format!("No docker-compose.yml or published GHCR image found for {owner}/{repo}"))
        }
        ParsedSourceInput::WebsiteUrl(_) => unreachable!(),
    }
}

async fn resolve_from_compose_yaml(
    http: &reqwest::Client,
    yaml: &str,
    fallback_name: &str,
    owner: Option<&str>,
    repo: Option<&str>,
    env_defaults: &std::collections::HashMap<String, String>,
    description: Option<String>,
    readme: Option<String>,
    source_url: Option<String>,
) -> Result<GitHubResolveResult, String> {
    let doc: serde_yaml::Value = serde_yaml::from_str(yaml)
        .map_err(|e| format!("Invalid compose YAML: {e}"))?;
    let services = doc
        .get("services")
        .and_then(|v| v.as_mapping())
        .ok_or_else(|| "Compose file has no services section".to_string())?;
    if services.is_empty() {
        return Err("Compose file defines 0 services".into());
    }

    // If a single-service compose file exists, parse it into full editable DeployWizard controls!
    if services.len() == 1 {
        let mut fallback_ghcr: Option<String> = None;
        let has_image = services.values().next().and_then(|s| s.get("image")).and_then(|v| v.as_str()).is_some();
        if !has_image {
            if let (Some(o), Some(r)) = (owner, repo) {
                let cand = format!("ghcr.io/{}/{}", o.to_lowercase(), r.to_lowercase());
                if fetch_oci_config_blob(http, &cand, "latest").await.is_some() {
                    fallback_ghcr = Some(format!("{cand}:latest"));
                }
            }
        }
        if let Some((name, img_repo, img_tag, mut ports, mut volumes, mut env, restart)) =
            parse_single_service_compose(yaml, fallback_name, fallback_ghcr.as_deref(), env_defaults)
        {
            // Supplement any missing ports/volumes/env from OCI config
            if ports.is_empty() || volumes.is_empty() {
                let inspected = inspect_image(http, &img_repo, &img_tag).await;
                if ports.is_empty() { ports = inspected.ports; }
                if volumes.is_empty() { volumes = inspected.volumes; }
                for e in inspected.env {
                    if !env.iter().any(|x| x.key == e.key) {
                        env.push(e);
                    }
                }
            }
            let web_port = infer_web_port(&ports);
            return Ok(GitHubResolveResult {
                name,
                image: img_repo,
                tag: img_tag,
                description: description.unwrap_or_else(|| format!("Imported from {}", source_url.as_deref().unwrap_or("GitHub"))),
                ports,
                volumes,
                env,
                restart_policy: restart,
                compose_yaml: None,
                web_port,
                readme,
                source_url,
                source_kind: "github-compose".into(),
                notes: Some("Imported from repository docker-compose.yml — all container, port, volume and Podman options are editable below.".into()),
            });
        }
        return Err("Single-service compose file uses `build:` without a published container image".into());
    }

    // Multi-service compose stack
    let env = extract_compose_env_placeholders(yaml, env_defaults);
    // Find first exposed port across services for web_port hint
    let mut first_ports = Vec::new();
    let expanded = if env_defaults.is_empty() { yaml.to_string() } else { crate::compose::interpolate_env(yaml, env_defaults) };
    if let Ok(ed) = serde_yaml::from_str::<serde_yaml::Value>(&expanded) {
        if let Some(svcs) = ed.get("services").and_then(|v| v.as_mapping()) {
            for svc in svcs.values() {
                if let Some(seq) = svc.get("ports").and_then(|v| v.as_sequence()) {
                    for p in seq {
                        if let Some(ps) = p.as_str() {
                            if let Some(pm) = parse_port_spec_hint(ps) {
                                first_ports.push(pm);
                            }
                        }
                    }
                }
            }
        }
    }
    let first_image = services
        .values()
        .find_map(|s| s.get("image").and_then(|v| v.as_str()))
        .unwrap_or(fallback_name);
    let (img_repo, img_tag) = split_image_and_tag(first_image);
    Ok(GitHubResolveResult {
        name: sanitize_slug(fallback_name),
        image: img_repo,
        tag: img_tag,
        description: description.unwrap_or_else(|| format!("Multi-service stack ({} services)", services.len())),
        ports: first_ports.clone(),
        volumes: Vec::new(),
        env,
        restart_policy: "unless-stopped".into(),
        compose_yaml: Some(yaml.to_string()),
        web_port: infer_web_port(&first_ports),
        readme,
        source_url,
        source_kind: "github-stack".into(),
        notes: Some(format!("Imported {}-service Compose stack from GitHub.", services.len())),
    })
}

/// Analyze startup container logs to produce actionable diagnostic hints when a deployment crashes.
pub fn diagnose_startup_logs(logs: &[String]) -> Vec<String> {
    let joined = logs.join("\n").to_lowercase();
    let mut hints = Vec::new();
    if joined.contains("permission denied") || joined.contains("eacces") || joined.contains("cannot create") {
        hints.push("Bind mount permission denied — on SELinux-enforcing hosts (Rocky/Fedora/RHEL), ensure `:Z` is set on host volume mounts, or check folder ownership.".into());
    }
    if joined.contains("eula") {
        hints.push("This image requires accepting a license agreement (add environment variable EULA=TRUE).".into());
    }
    if joined.contains("address already in use") || joined.contains("port is already allocated") {
        hints.push("Host port is already in use — change the host port mapping to a free port.".into());
    }
    if joined.contains("db_hostname") || joined.contains("postgres") && (joined.contains("connection refused") || joined.contains("not been specified")) {
        hints.push("This application requires a database service (deploy via the curated multi-service Template or add a Postgres/MariaDB service in Compose Stacks).".into());
    }
    if joined.contains("out of memory") || joined.contains("oomkilled") || joined.contains("cannot allocate memory") {
        hints.push("Container ran out of memory — reduce its MEMORY limit or free host RAM.".into());
    }
    hints
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_has_required_apps() {
        let c = catalog();
        assert!(c.len() >= 14, "catalog has {} apps", c.len());
        for needle in ["Jellyfin", "Immich", "Vaultwarden", "Pi-hole", "Home Assistant", "Uptime Kuma", "Nginx Proxy Manager", "Caddy", "Nextcloud", "Minecraft Server", "Syncthing", "Grafana", "Portainer"] {
            assert!(c.iter().any(|a| a.name == needle), "missing {needle}");
        }
        for a in &c {
            assert!(!a.image.is_empty());
            assert!(!a.id.is_empty());
        }
        let immich = c.iter().find(|a| a.id == "immich").unwrap();
        let yaml = immich.compose_yaml.as_deref().unwrap();
        assert!(yaml.contains("ghcr.io/immich-app/immich-server"));
        assert!(yaml.contains("valkey"));
        assert!(yaml.contains("vectorchord"));
    }

    #[test]
    fn parses_registry_and_www_authenticate() {
        assert_eq!(parse_registry_repo("nextcloud"), ("registry-1.docker.io".into(), "library/nextcloud".into()));
        assert_eq!(parse_registry_repo("deluan/navidrome:latest"), ("registry-1.docker.io".into(), "deluan/navidrome".into()));
        assert_eq!(parse_registry_repo("ghcr.io/immich-app/immich-server:release"), ("ghcr.io".into(), "immich-app/immich-server".into()));
        let auth = parse_www_authenticate(r#"Bearer realm="https://auth.docker.io/token",service="registry.docker.io",scope="repository:deluan/navidrome:pull""#).unwrap();
        assert_eq!(auth.0, "https://auth.docker.io/token");
        assert_eq!(auth.1.as_deref(), Some("registry.docker.io"));
        assert_eq!(auth.2.as_deref(), Some("repository:deluan/navidrome:pull"));
    }

    #[test]
    fn extracts_oci_and_readme_defaults() {
        let nav_cfg = serde_json::json!({
            "ExposedPorts": { "4533/tcp": {} },
            "Volumes": { "/data": {}, "/music": {} },
            "Env": ["PATH=/usr/bin", "ND_PORT=4533", "EULA="]
        });
        let (ports, vols, env) = extract_oci_defaults("navidrome", &nav_cfg);
        assert_eq!(ports.len(), 1);
        assert_eq!(ports[0].host, 4533);
        assert_eq!(vols.len(), 2);
        assert_eq!(vols[0].host, "/data/navidrome/data");
        assert_eq!(vols[1].host, "/data/navidrome/music");
        assert!(env.iter().any(|x| x.key == "EULA" && x.required == Some(true)));

        let readme = "Run with:\ndocker run -d -p 8123:8123 -v /PATH_TO_CONFIG:/config homeassistant/home-assistant:stable\n";
        let (rp, rv) = extract_readme_hints("home-assistant", readme);
        assert_eq!(rp.len(), 1);
        assert_eq!(rp[0].host, 8123);
        assert_eq!(rv.len(), 1);
        assert_eq!(rv[0].container, "/config");
        assert_eq!(rv[0].host, "/data/home-assistant/config");
    }

    #[test]
    fn diagnoses_common_crash_logs() {
        let hints = diagnose_startup_logs(&[
            "/entrypoint.sh: cannot create /var/www/html/lock: Permission denied".into(),
            "[ERROR] Please accept the Minecraft EULA by adding -e EULA=TRUE".into(),
        ]);
        assert!(hints.iter().any(|h| h.contains(":Z")));
        assert!(hints.iter().any(|h| h.contains("EULA=TRUE")));
    }

    #[test]
    fn parses_github_urls_and_extracts_from_html() {
        assert_eq!(
            parse_source_input("https://github.com/piskevalee-cpu/OpenSync"),
            ParsedSourceInput::GitHubRepo { owner: "piskevalee-cpu".into(), repo: "OpenSync".into(), branch: None, subpath: None }
        );
        assert_eq!(
            parse_source_input("https://github.com/piskevalee-cpu/OpenSync/pkgs/container/opensync"),
            ParsedSourceInput::GitHubPackage { owner: "piskevalee-cpu".into(), repo: Some("OpenSync".into()), package: "opensync".into() }
        );
        assert_eq!(
            parse_source_input("https://github.com/piskevalee-cpu/OpenSync/blob/main/docker-compose.yml"),
            ParsedSourceInput::RawComposeUrl {
                url: "https://raw.githubusercontent.com/piskevalee-cpu/OpenSync/main/docker-compose.yml".into(),
                owner: Some("piskevalee-cpu".into()),
                repo: Some("OpenSync".into()),
                branch: Some("main".into()),
            }
        );
        assert_eq!(
            parse_source_input("docker pull ghcr.io/piskevalee-cpu/opensync:latest"),
            ParsedSourceInput::ImageRef("ghcr.io/piskevalee-cpu/opensync:latest".into())
        );
        assert_eq!(
            parse_source_input("https://opensync.pskv.cc/"),
            ParsedSourceInput::WebsiteUrl("https://opensync.pskv.cc/".into())
        );

        let html = r#"<a href="https://github.com/piskevalee-cpu/OpenSync">GitHub</a><a href="https://github.com/piskevalee-cpu/OpenSync/releases/latest">Release</a>"#;
        assert_eq!(extract_github_repo_from_html(html), Some(("piskevalee-cpu".into(), "OpenSync".into())));
        assert!(is_safe_public_url("https://opensync.pskv.cc/"));
        assert!(!is_safe_public_url("http://127.0.0.1:8440/"));
        assert!(!is_safe_public_url("http://100.68.196.2:8440/"));
        assert!(!is_safe_public_url("http://192.168.1.1/"));
    }

    #[test]
    fn parses_opensync_single_service_compose() {
        let yaml = r#"
services:
  opensync:
    image: ghcr.io/piskevalee-cpu/opensync:latest
    ports:
      - "3000:3000"
    volumes:
      - opensync-data:/data
    restart: unless-stopped
volumes:
  opensync-data:
"#;
        let parsed = parse_single_service_compose(yaml, "OpenSync", None, &std::collections::HashMap::new()).unwrap();
        assert_eq!(parsed.0, "opensync");
        assert_eq!(parsed.1, "ghcr.io/piskevalee-cpu/opensync");
        assert_eq!(parsed.2, "latest");
        assert_eq!(parsed.3.len(), 1);
        assert_eq!(parsed.3[0].host, 3000);
        assert_eq!(parsed.4.len(), 1);
        assert_eq!(parsed.4[0].host, "opensync-data");
        assert_eq!(parsed.4[0].container, "/data");
        assert_eq!(parsed.6, "unless-stopped");
    }
}
