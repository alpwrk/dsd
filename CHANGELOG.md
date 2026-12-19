# Changelog

All notable changes to **DSD (Dank Server Dashboard)** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.4] - 2026-12-19
### Added
- POSIX `sh` prebuilt-binary installer (`install.sh`), offline test suite (`tests/install_test.sh`), and GitHub Actions static musl release workflow (`.github/workflows/release.yml` for `x86_64`, `aarch64`, and `armv7`).

### Fixed
- Fixed `.github/workflows/release.yml` (`taiki-e/install-action@cross` step syntax, Node 22 for Vite 8, binary smoke test, and atomic `publish` job).
- Hardened `install.sh`: fixed `usage()` source-code leak, exact JSON object parsing (pretty & minified), private-repo API asset downloads (`Accept: application/octet-stream`), `gzip`/`ca-certificates` dependency checks, strict SHA-256 verification, exit-code smoke testing (catches `SIGILL`), atomic upgrades with `systemctl restart`, sudo-safe `--uninstall`, port range validation (1-65535), and Tailscale `curl` requirement warning.

## [0.1.3] - 2026-12-19
### Added
- Official Docker and Tailscale SVG brand marks (`BrandIcons.tsx`) across sidebar, Overview, Docker Hub, and Tailscale Tunnel pages.

### Fixed
- Persisted `severity` and `duration_secs` on alert rules and `kind`/`enabled` on webhooks with additive SQLite migrations.
- Fixed alert evaluator `!=` operator and added `disk_pct`, `swap_pct`, `load_5`, `load_15`, and `temp_max` metric evaluation.
- Fixed systemd user-scope unit listing (`--user`) and query-param scope/user forwarding on systemd actions.
- Pinned `latest` tag first in Docker Hub `TagPicker` for large repositories and fixed `DeployWizard` explicit `:tag` parsing.
- Fixed Compose visual editor flattening of long-syntax ports/volumes and honest `deployed: false` reporting when container engine is unavailable.

## [0.1.2] - 2026-12-19
### Changed
- Removed sidebar `WORKSPACE` heading and unified chart/meter colors into a clean monochrome + T3 indigo-blue (`#5b72f5`) palette with flat subtle fills (no rainbow gradients).
- Renamed App Store to **Docker Hub** with full live Docker Hub v3 catalog browsing & search, real repository icons (`logo_url`), category/Official/Verified filters, pagination, live README/details drawer (`/api/appstore/repo`), and guided Docker/Podman install wizard.

## [0.1.1] - 2026-12-19
### Changed
- Reworked dashboard visual design to match `pingdotgg/t3code` aesthetic: true-black `#000` canvas and sidebar, flat neutral raised surfaces with `1px` hairline borders, T3 indigo-blue (`oklch(0.571 0.21 264)`) primary actions, compact 52px topbar & 240px monochrome sidebar, and refined developer-tool typography and density.

## [0.1.0] - 2026-12-18
### Added
- Initial architecture, versioning system, and unified API contract for DSD (Dank Server Dashboard).
- Rust (`axum` + `rusqlite`) single-binary backend with embedded React/Vite/Tailwind CSS frontend.
- Unified Docker + Podman (rootful and per-user rootless) container and Compose stack management.
- Seamless Tailscale GUI detector, installer, login wizard, and `tailscale serve` configurator.
- Docker Hub App Store with curated homelab templates and OCI `HEAD` digest Update Center.
- Linux host user management, per-user service views, DSD RBAC, bookmarks, systemd/Proxmox, web terminal, and alerts.
