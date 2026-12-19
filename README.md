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

### Install (prebuilt binary, recommended for old/low-power machines)
Downloads a single static binary from the latest GitHub release - nothing is compiled on your machine:

```bash
curl -fsSL https://raw.githubusercontent.com/piskevalee-cpu/dsd/main/install.sh | sh
```

The installer checks dependencies first and offers to install missing ones (curl/wget, tar, gzip, ca-certificates, coreutils), verifies the SHA-256 checksum, installs to `/usr/local/bin` (or `~/.local/bin`), and optionally registers the `dsd` systemd service on port 8440. Useful flags: `--dry-run` (print the plan, change nothing), `--yes` (unattended), `--version 0.1.4`, `--no-service`, `--uninstall`. For private repos, pass `DSD_GITHUB_TOKEN=...`. Run `sh install.sh --help` for all options. Tests: `sh tests/install_test.sh`.

### Build from source
```bash
make build
./target/release/dsd
```

## Versioning
This project uses Semantic Versioning tracked in [`VERSION`](VERSION) and [`CHANGELOG.md`](CHANGELOG.md).
