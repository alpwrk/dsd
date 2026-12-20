# DSD — API & WebSocket Contract (v0.1.0)

All REST API endpoints are prefixed with `/api`. JSON is used for all requests and responses.
Authentication uses an HttpOnly session cookie (`dsd_session`) or optional `Tailscale-User-Login` header when behind `tailscale serve`.

## 1. Health & Auth
- `GET /api/health` -> `{ "status": "ok", "version": "0.1.0", "hostname": "homelab", "needs_setup": bool }`
- `POST /api/auth/setup` `{ "username": string, "password": string }` -> creates initial Admin user (only when `needs_setup: true`), sets session cookie, returns `{ "user": UserInfo }`.
- `POST /api/auth/login` `{ "username": string, "password": string }` -> sets session cookie, returns `{ "user": UserInfo }`.
- `POST /api/auth/logout` -> clears session cookie, returns `{ "ok": true }`.
- `GET /api/auth/me` -> `{ "user": UserInfo | null, "needs_setup": bool, "tailscale_auth": bool }`
  - `UserInfo`: `{ "id": i64, "username": string, "role": "admin" | "operator" | "viewer", "created_at": string }`

## 2. System Telemetry & Real-time WS
- `GET /api/metrics/current` -> `SystemSnapshot`
  - `SystemSnapshot`:
    ```json
    {
      "timestamp": 1734560000,
      "hostname": "server",
      "os": "Arch Linux",
      "kernel": "6.11.0",
      "uptime_secs": 123456,
      "cpu_usage_pct": 14.2,
      "cpu_cores": [12.0, 16.4],
      "load_avg": [0.42, 0.38, 0.31],
      "mem_used_bytes": 2147483648,
      "mem_total_bytes": 17179869184,
      "swap_used_bytes": 0,
      "swap_total_bytes": 4294967296,
      "disks": [{ "name": "nvme0n1p2", "mount": "/", "fs": "ext4", "used_bytes": 50000000000, "total_bytes": 250000000000 }],
      "networks": [{ "name": "eth0", "rx_bytes_sec": 1024, "tx_bytes_sec": 512, "rx_total": 99999, "tx_total": 88888 }],
      "temps": [{ "label": "CPU", "celsius": 45.0 }]
    }
    ```
- `GET /api/metrics/history?range=1h|24h|7d` -> `{ "points": [{ "timestamp": i64, "cpu_pct": f32, "mem_pct": f32, "net_rx": u64, "net_tx": u64 }] }`
- `WS /api/ws/telemetry` -> pushes JSON envelopes every 2s: `{ "type": "metrics", "data": SystemSnapshot }` and `{ "type": "alert", "data": AlertEvent }`.

## 3. Unified Containers & Compose Stacks (Docker + Podman)
- `GET /api/runtimes` -> `{ "runtimes": [{ "id": string, "engine": "docker"|"podman", "scope": "system"|"rootless", "owner": string, "uid": u32|null, "socket": string, "available": bool, "version": string|null, "error": string|null }] }`
- `GET /api/containers` -> `{ "containers": [ContainerInfo] }`
  - `ContainerInfo`:
    ```json
    {
      "id": "abc123",
      "name": "jellyfin",
      "image": "lscr.io/linuxserver/jellyfin:latest",
      "state": "running",
      "status": "Up 3 hours",
      "engine": "docker" | "podman",
      "runtime_id": "docker-system",
      "owner": "root",
      "stack": "media" | null,
      "ports": ["8096->8096/tcp"],
      "created": 1734500000,
      "update_available": false
    }
    ```
- `POST /api/containers/:runtime_id/:id/:action` (`action`: `start` | `stop` | `restart` | `pause` | `unpause` | `remove`) -> `{ "ok": true }`
- `GET /api/containers/:runtime_id/:id/logs?tail=200` -> `{ "lines": [string] }`
- `WS /api/ws/containers/:runtime_id/:id/logs` -> streams live log lines as text frames.
- `GET /api/stacks` -> `{ "stacks": [{ "name": string, "path": string, "engine": "docker"|"podman", "owner": string, "status": "running"|"partial"|"stopped", "compose_yaml": string, "services_count": usize }] }`
- `POST /api/stacks` `{ "name": string, "engine": "docker"|"podman", "owner": string|null, "compose_yaml": string, "deploy": bool }` -> saves `compose.yaml` and optionally runs `up -d`.
- `PUT /api/stacks/:name` `{ "compose_yaml": string, "engine": "docker"|"podman", "redeploy": bool }` -> updates stack & optionally redeploys.
- `DELETE /api/stacks/:name?remove_files=compose` runs Compose down without deleting volumes, then removes the four recognized Compose filenames and `.dsd-meta.json`. Other files remain. Omit `remove_files` or use `false` to keep the stack listed. Use `true` to delete the entire stack directory including local data; as an escape hatch for stale stacks, `true` still removes the directory when Compose down fails (e.g. the engine is gone) and returns `{"ok":true,"warning":"Compose down failed: …"}` — containers may be orphaned in that case. Otherwise returns `{"ok":true}` on success or an HTTP error if teardown or cleanup fails.

## 4. Docker Hub App Store & Update Center
- `GET /api/appstore/catalog` -> `{ "apps": [CatalogApp] }` (featured curated homelab templates: Jellyfin, Immich, Vaultwarden, Pi-hole, Home Assistant, Uptime Kuma, Nginx Proxy Manager, Caddy, Nextcloud, Portainer, etc.)
  - `CatalogApp`: `{ "id": string, "name": string, "tagline": string, "category": string, "image": string, "tag": string, "icon": string, "ports": [{ "host": u16, "container": u16, "proto": "tcp"|"udp" }], "volumes": [{ "host": string, "container": string }], "env": [{ "key": string, "value": string, "description": string }], "recommended_engine": "podman"|"docker" }`
- `GET /api/appstore/search?q=<query>&page=1` -> `{ "results": [{ "name": string, "description": string, "star_count": u64, "pull_count": u64, "is_official": bool, "is_automated": bool }] }` (proxies Docker Hub v2 search)
- `GET /api/appstore/tags?repo=<namespace/name>` -> `{ "tags": [{ "name": string, "last_updated": string|null, "full_size": u64|null }] }`
- `POST /api/appstore/deploy` `{ "name": string, "image": string, "tag": string, "engine": "docker"|"podman", "owner": string|null, "ports": [{ "host": u16, "container": u16, "proto": string }], "volumes": [{ "host": string, "container": string }], "env": [{ "key": string, "value": string }], "restart_policy": string }` -> generates `compose.yaml` in stacks dir and deploys it!
- `GET /api/updates` -> `{ "containers": [{ "runtime_id": string, "container_id": string, "name": string, "image": string, "engine": string, "local_digest": string|null, "remote_digest": string|null, "update_available": bool, "checked_at": string|null }], "host_packages": { "manager": string|null, "pending_count": u32, "checked_at": string|null } }`
- `POST /api/updates/check` -> triggers OCI Registry `HEAD` digest check across all running containers and returns updated list.
- `POST /api/updates/apply` `{ "runtime_id": string, "container_id": string }` -> pulls newer image and recreates container/stack.

## 5. Tailscale Seamless GUI Tunnel
- `GET /api/tailscale/status` ->
  ```json
  {
    "installed": true,
    "daemon_running": true,
    "backend_state": "Running" | "NeedsLogin" | "Stopped" | "NotInstalled",
    "self_node": { "hostname": "homelab", "dns_name": "homelab.tailnet.ts.net", "ips": ["100.64.0.1"], "os": "linux", "online": true } | null,
    "auth_url": "https://login.tailscale.com/a/..." | null,
    "serve_enabled": false,
    "serve_url": "https://homelab.tailnet.ts.net" | null,
    "peers": [{ "id": string, "hostname": string, "dns_name": string, "ips": [string], "os": string, "online": bool, "direct": bool, "relay": string|null, "last_seen": string|null, "exit_node": bool }]
  }
  ```
- `POST /api/tailscale/install` -> starts installation job (`curl -fsSL https://tailscale.com/install.sh | sh`), returns `{ "job_id": string }`.
- `WS /api/ws/tailscale/install/:job_id` -> streams installer stdout/stderr live, ends with `{"done": true, "success": bool}`.
- `POST /api/tailscale/login` `{ "auth_key": string|null, "hostname": string|null, "accept_routes": bool }` -> runs `tailscale up` (or with `--authkey`), captures and returns `{ "auth_url": string|null, "backend_state": string, "message": string }`.
- `POST /api/tailscale/serve` `{ "enable": bool, "port": u16 }` -> runs `tailscale serve --bg <port>` (or `reset`), returns `{ "ok": true, "serve_url": string|null }`.

## 6. Users & Per-User Services
- `GET /api/users/host` -> `{ "users": [{ "username": string, "uid": u32, "gid": u32, "home": string, "shell": string, "groups": [string], "linger": bool, "has_podman_socket": bool, "ssh_keys_count": usize }] }`
- `POST /api/users/host` `{ "username": string, "shell": string|null, "groups": [string], "enable_linger": bool }` -> creates Linux user (admin only).
- `POST /api/users/host/:username/linger` `{ "enabled": bool }` -> toggles `loginctl enable-linger` / `disable-linger`.
- `GET /api/users/host/:username/services` -> `{ "podman_containers": [ContainerInfo], "systemd_user_units": [SystemdUnit] }`
- `GET /api/users/dsd` -> `{ "users": [UserInfo], "audit_log": [{ "id": i64, "username": string, "action": string, "target": string, "created_at": string }] }`
- `POST /api/users/dsd` `{ "username": string, "password": string, "role": "admin"|"operator"|"viewer" }`
- `DELETE /api/users/dsd/:id`

## 7. Bookmarks, Systemd, Proxmox, Alerts & Terminal
- `GET /api/bookmarks` / `POST /api/bookmarks` / `PUT /api/bookmarks/:id` / `DELETE /api/bookmarks/:id`
  - `Bookmark`: `{ "id": i64, "name": string, "url": string, "category": string, "icon": string, "check_enabled": bool, "status": "up"|"down"|"unknown", "latency_ms": u32|null, "uptime_24h": f32|null }`
- `GET /api/systemd/units?scope=system|user&user=<name>` -> `{ "units": [SystemdUnit] }`
  - `SystemdUnit`: `{ "name": string, "load": string, "active": string, "sub": string, "description": string }`
- `POST /api/systemd/units/:name/:action` (`start`|`stop`|`restart`|`reload`)
- `GET /api/systemd/units/:name/logs?lines=150` -> `{ "lines": [string] }`
- `GET /api/proxmox/status` -> `{ "configured": bool, "connected": bool, "nodes": [...], "guests": [{ "vmid": u32, "name": string, "node": string, "kind": "qemu"|"lxc", "status": string, "cpu": f64, "mem": u64, "maxmem": u64 }] }`
- `POST /api/proxmox/config` `{ "url": string, "token_id": string, "token_secret": string, "insecure_tls": bool }`
- `POST /api/proxmox/guests/:node/:kind/:vmid/:action` (`start`|`shutdown`|`stop`|`reboot`)
- `GET /api/alerts` -> `{ "rules": [AlertRule], "events": [AlertEvent], "webhooks": [WebhookConfig] }`
- `POST /api/alerts/rules` / `DELETE /api/alerts/rules/:id` / `POST /api/alerts/webhooks` / `DELETE /api/alerts/webhooks/:id`
- `WS /api/ws/terminal?mode=host|container&runtime_id=...&container_id=...` -> bidirectional PTY WebSocket (JSON resize `{ "type": "resize", "cols": 120, "rows": 32 }` or raw UTF-8 stdin/stdout).
