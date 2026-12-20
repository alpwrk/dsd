<p align="center">
  <img src="assets/logo.png" width="220" alt="dsd">
</p>

#

Dank Server Dashboard (dsd) is a lightweight homelab server dashboard built as a single Rust binary with an embedded React frontend. It monitors system telemetry, manages Docker and Podman containers, stacks, and pods, checks image and host OS updates, sets up Tailscale, browses Docker Hub, manages Linux/dashboard users and systemd services, and provides persistent web terminals and webhook alerts.

Built for fun with AI. Still under development.

## Install

```sh
curl -fsSL https://dsd.pskv.cc/install.sh | sh
```

Useful flags: `--dry-run`, `--yes`, `--version <ver>`, `--no-service`, `--uninstall`. Run `sh install.sh --help` for all options.

### NixOS (beta)

NixOS's `/etc` is read-only, so the installer cannot write a systemd unit there. On NixOS it installs the binary and data as usual, then writes a ready-to-paste declarative snippet to `/var/lib/dsd/dsd-nixos.nix`. Add it to your configuration (or import it from your own module) and rebuild:

```sh
sudo nixos-rebuild switch
systemctl status dsd        # once the snippet is in your configuration
```

Re-running the installer on NixOS updates the binary and restarts the service; if you changed `--port`/`--host`/`--prefix`/`--state-dir`, it also updates the snippet and tells you a rebuild is needed. In-dashboard self-update works as usual (declare the service once, updates restart it). Until the snippet is declared, start DSD manually with the command the installer prints, or pass `--no-service`, or provide the installer's dependencies with `nix-shell -p curl gnutar gzip coreutils`.

## Container files

Select **Containers** in **Files**, or use the folder button on a container. Operators and admins can browse, preview, download, upload, create directories and copy within a Docker or Podman container, even when it is stopped. DSD never starts the container for file access. Changes in a bind mount or volume can affect shared data.

Rename, move and delete require a running container and local access to its process root. DSD verifies the container ID in the process cgroup and uses Linux `openat2` for direct access. Otherwise it uses the runtime archive API. Listing a large directory through that API can take time because the runtime streams its entire subtree. Uploads and copies need temporary disk space on the DSD host.

Moves stay on one filesystem. Archive copies support regular files and directories without links or special files. The browser excludes `/proc`, `/sys` and `/dev`.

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
