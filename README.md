<p align="center">
  <img src="assets/logo.png" width="220" alt="dsd">
</p>

#

Dank Server Dashboard (dsd) is a lightweight homelab server dashboard built as a single Rust binary with an embedded React frontend. It monitors system telemetry, manages Docker and Podman containers, stacks, and pods, checks image and host OS updates, sets up Tailscale, browses Docker Hub, manages Linux/dashboard users and systemd services, and provides persistent web terminals and webhook alerts.

Built for fun with AI. Still under development.

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/piskevalee-cpu/dsd/main/install.sh | sh
```

Useful flags: `--dry-run`, `--yes`, `--version <ver>`, `--no-service`, `--uninstall`. Run `sh install.sh --help` for all options.

## Build from source

Requires Rust (stable) and Node.js.

```sh
git clone https://github.com/piskevalee-cpu/dsd.git
cd dsd
make build
./target/release/dsd
```

## Credits

- [OpenCode](https://opencode.ai) for the pixel wordmark logo inspiration
- [unslop](https://github.com/heydamir/unslop) by Damir Sokolovsky ([@heydamir](https://x.com/heydamir)), CC BY 4.0
- [Apple](https://developer.apple.com/fonts/) (SF Mono) and [JetBrains Mono](https://www.jetbrains.com/lp/mono/)
- [Tailscale](https://tailscale.com), [Docker](https://www.docker.com), [Podman](https://podman.io)
- [xterm.js](https://xtermjs.org), [Lucide](https://lucide.dev), [axum](https://github.com/tokio-rs/axum)
