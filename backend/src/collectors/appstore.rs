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
}
