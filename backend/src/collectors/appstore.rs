use crate::models::*;

fn p(host: u16, container: u16) -> PortMapping { PortMapping { host, container, proto: "tcp".into() } }
fn v(host: &str, container: &str) -> VolumeMapping { VolumeMapping { host: host.into(), container: container.into() } }
fn e(key: &str, value: &str, description: &str) -> EnvVar { EnvVar { key: key.into(), value: value.into(), description: description.into() } }

pub fn catalog() -> Vec<CatalogApp> {
    vec![
        CatalogApp { id: "jellyfin".into(), name: "Jellyfin".into(), tagline: "Media server for movies, music and photos".into(), category: "Media".into(), image: "jellyfin/jellyfin".into(), tag: "latest".into(), icon: "🎬".into(),
            ports: vec![p(8096, 8096)], volumes: vec![v("/data/jellyfin/config", "/config"), v("/data/media", "/media")], env: vec![e("TZ", "UTC", "Timezone")], recommended_engine: "docker".into() },
        CatalogApp { id: "immich".into(), name: "Immich".into(), tagline: "Self-hosted photo backup for mobile devices".into(), category: "Photos".into(), image: "ghcr.io/immich-app/immich-server".into(), tag: "release".into(), icon: "📸".into(),
            ports: vec![p(2283, 3001)], volumes: vec![v("/data/immich", "/usr/src/app/upload")], env: vec![e("DB_DATA_LOCATION", "/data/immich-postgres", "Postgres data dir"), e("IMMICH_VERSION", "release", "Version")], recommended_engine: "docker".into() },
        CatalogApp { id: "vaultwarden".into(), name: "Vaultwarden".into(), tagline: "Lightweight Bitwarden-compatible password manager".into(), category: "Security".into(), image: "vaultwarden/server".into(), tag: "latest".into(), icon: "🔐".into(),
            ports: vec![p(8080, 80)], volumes: vec![v("/data/vaultwarden", "/data")], env: vec![e("SIGNUPS_ALLOWED", "true", "Allow signups")], recommended_engine: "docker".into() },
        CatalogApp { id: "pihole".into(), name: "Pi-hole".into(), tagline: "Network-wide DNS adblocking".into(), category: "Network".into(), image: "pihole/pihole".into(), tag: "latest".into(), icon: "🕳️".into(),
            ports: vec![p(53, 53), PortMapping { host: 53, container: 53, proto: "udp".into() }, p(8081, 80)], volumes: vec![v("/data/pihole/dnsmasq", "/etc/dnsmasq.d")], env: vec![e("TZ", "UTC", "Timezone"), e("WEBPASSWORD", "", "Admin password")], recommended_engine: "docker".into() },
        CatalogApp { id: "home-assistant".into(), name: "Home Assistant".into(), tagline: "Home automation hub (use host networking on bare metal)".into(), category: "Smart Home".into(), image: "ghcr.io/home-assistant/home-assistant".into(), tag: "stable".into(), icon: "🏠".into(),
            ports: vec![p(8123, 8123)], volumes: vec![v("/data/home-assistant", "/config")], env: vec![e("TZ", "UTC", "Timezone")], recommended_engine: "docker".into() },
        CatalogApp { id: "uptime-kuma".into(), name: "Uptime Kuma".into(), tagline: "Fancy self-hosted monitoring / status page".into(), category: "Monitoring".into(), image: "louislam/uptime-kuma".into(), tag: "1".into(), icon: "💚".into(),
            ports: vec![p(3001, 3001)], volumes: vec![v("/data/uptime-kuma", "/app/data")], env: vec![], recommended_engine: "docker".into() },
        CatalogApp { id: "npm".into(), name: "Nginx Proxy Manager".into(), tagline: "Reverse proxy with a friendly UI and Let's Encrypt".into(), category: "Network".into(), image: "jc21/nginx-proxy-manager".into(), tag: "latest".into(), icon: "🌐".into(),
            ports: vec![p(80, 80), p(443, 443), p(81, 81)], volumes: vec![v("/data/npm/data", "/data"), v("/data/npm/letsencrypt", "/etc/letsencrypt")], env: vec![], recommended_engine: "docker".into() },
        CatalogApp { id: "caddy".into(), name: "Caddy".into(), tagline: "Automatic HTTPS web server".into(), category: "Network".into(), image: "caddy".into(), tag: "latest".into(), icon: "🦆".into(),
            ports: vec![p(80, 80), p(443, 443)], volumes: vec![v("/data/caddy/data", "/data"), v("/data/caddy/config", "/config")], env: vec![], recommended_engine: "docker".into() },
        CatalogApp { id: "nextcloud".into(), name: "Nextcloud".into(), tagline: "Self-hosted files, calendar and collaboration suite".into(), category: "Productivity".into(), image: "nextcloud".into(), tag: "latest".into(), icon: "☁️".into(),
            ports: vec![p(8082, 80)], volumes: vec![v("/data/nextcloud/html", "/var/www/html")], env: vec![e("MYSQL_PASSWORD", "", "DB password"), e("MYSQL_DATABASE", "nextcloud", "DB name")], recommended_engine: "docker".into() },
        CatalogApp { id: "syncthing".into(), name: "Syncthing".into(), tagline: "Peer-to-peer file synchronisation".into(), category: "Files".into(), image: "syncthing/syncthing".into(), tag: "latest".into(), icon: "🔄".into(),
            ports: vec![p(8384, 8384), p(22000, 22000)], volumes: vec![v("/data/syncthing", "/var/syncthing")], env: vec![e("PUID", "1000", "User id"), e("PGID", "1000", "Group id")], recommended_engine: "podman".into() },
        CatalogApp { id: "grafana".into(), name: "Grafana".into(), tagline: "Dashboards for metrics, logs and traces".into(), category: "Monitoring".into(), image: "grafana/grafana".into(), tag: "latest".into(), icon: "📊".into(),
            ports: vec![p(3000, 3000)], volumes: vec![v("/data/grafana", "/var/lib/grafana")], env: vec![e("GF_SECURITY_ADMIN_PASSWORD", "admin", "Admin password")], recommended_engine: "docker".into() },
        CatalogApp { id: "portainer".into(), name: "Portainer".into(), tagline: "Manage Docker, Podman and Kubernetes from a UI".into(), category: "Management".into(), image: "portainer/portainer-ce".into(), tag: "latest".into(), icon: "🐳".into(),
            ports: vec![p(9443, 9443), p(9000, 9000)], volumes: vec![v("portainer_data", "/data"), v("/var/run/docker.sock", "/var/run/docker.sock")], env: vec![], recommended_engine: "docker".into() },
        CatalogApp { id: "overseerr".into(), name: "Overseerr".into(), tagline: "Request management for Jellyfin/Plex media".into(), category: "Media".into(), image: "sctx/overseerr".into(), tag: "latest".into(), icon: "🎟️".into(),
            ports: vec![p(5055, 5055)], volumes: vec![v("/data/overseerr", "/app/config")], env: vec![e("TZ", "UTC", "Timezone")], recommended_engine: "docker".into() },
        CatalogApp { id: "paperless".into(), name: "Paperless-ngx".into(), tagline: "Document management for scanned paperwork".into(), category: "Productivity".into(), image: "ghcr.io/paperless-ngx/paperless-ngx".into(), tag: "latest".into(), icon: "🗂️".into(),
            ports: vec![p(8000, 8000)], volumes: vec![v("/data/paperless/data", "/usr/src/paperless/data"), v("/data/paperless/media", "/usr/src/paperless/media")], env: vec![e("PAPERLESS_SECRET_KEY", "change-me", "Secret key")], recommended_engine: "docker".into() },
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn catalog_has_required_apps() {
        let c = catalog();
        assert!(c.len() >= 12, "catalog has {} apps", c.len());
        for needle in ["Jellyfin", "Immich", "Vaultwarden", "Pi-hole", "Home Assistant", "Uptime Kuma", "Nginx Proxy Manager", "Caddy", "Nextcloud", "Syncthing", "Grafana", "Portainer"] {
            assert!(c.iter().any(|a| a.name == needle), "missing {needle}");
        }
        for a in &c {
            assert!(!a.image.is_empty());
            assert!(!a.id.is_empty());
        }
    }
}
