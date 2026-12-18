# Changelog

All notable changes to **DSD (Dank Server Dashboard)** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.1.0] - 2026-12-18
### Added
- Initial architecture, versioning system, and unified API contract for DSD (Dank Server Dashboard).
- Rust (`axum` + `rusqlite`) single-binary backend with embedded React/Vite/Tailwind CSS frontend.
- Unified Docker + Podman (rootful and per-user rootless) container and Compose stack management.
- Seamless Tailscale GUI detector, installer, login wizard, and `tailscale serve` configurator.
- Docker Hub App Store with curated homelab templates and OCI `HEAD` digest Update Center.
- Linux host user management, per-user service views, DSD RBAC, bookmarks, systemd/Proxmox, web terminal, and alerts.
