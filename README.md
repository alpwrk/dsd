<img src="assets/icon.svg" width="64" height="64" alt="DSD Logo">

# DSD — Dank Server Dashboard

A lightweight, single-binary homelab server dashboard & management plane built in **Rust (`axum` + SQLite)** with an embedded **React + TypeScript + Tailwind CSS** frontend, designed for older/constrained hardware and seamless access over **Tailscale**.

## Features
- **Live System Telemetry:** CPU, RAM/Swap, Disk, Network, Temperatures, and SQLite-backed history charts.
- **Unified Docker + Podman Engine:** Auto-detects Docker, rootful Podman, and per-user rootless Podman sockets; manage Compose stacks with a bidirectional visual/YAML editor.
- **Docker Hub App Store:** Featured homelab templates + live Docker Hub search with guided deploy to Docker or Podman.
- **Update Center:** Zero-pull OCI registry `HEAD` digest checking (Docker Hub, GHCR, LSCR, Quay) + 1-click container/stack updates.
- **Seamless Tailscale GUI Wizard:** Auto-detects Tailscale, offers 1-click installation with live logs, browser auth flow, and `tailscale serve` HTTPS setup.
- **Users & Per-User Services:** Linux users, groups, SSH keys, linger control, per-user rootless Podman & `systemd --user` services, plus DSD RBAC & audit log.
- **Infrastructure, Terminal & Alerts:** Bookmarks + health prober, systemd (`journalctl`), optional Proxmox VE, `xterm.js` web terminal, and webhook alerts.

## Quick Start
```bash
make build
./target/release/dsd
```

## Versioning
This project uses Semantic Versioning tracked in [`VERSION`](VERSION) and [`CHANGELOG.md`](CHANGELOG.md).
