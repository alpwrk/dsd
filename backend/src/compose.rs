use crate::auth::{ApiErr, ApiResult};
use crate::models::*;
use crate::state::AppState;
use crate::util;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StackMeta {
    pub engine: String,
    pub owner: String,
}

fn meta_path(dir: &Path) -> PathBuf { dir.join(".dsd-meta.json") }
fn compose_file(dir: &Path) -> Option<PathBuf> {
    for name in ["compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml"] {
        let p = dir.join(name);
        if p.exists() { return Some(p); }
    }
    None
}

pub fn validate_stack_name(name: &str) -> ApiResult<()> {
    if name.is_empty() || name.len() > 64 || name.contains("..") || name.contains('/') || name.contains('\\') {
        return Err(ApiErr::bad("invalid stack name"));
    }
    if !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.') {
        return Err(ApiErr::bad("stack name may only contain letters, digits, '-' '_' '.'"));
    }
    Ok(())
}

pub fn generate_compose_yaml(
    name: &str,
    image: &str,
    ports: &[PortMapping],
    volumes: &[VolumeMapping],
    env: &[EnvVar],
    restart_policy: &str,
) -> String {
    let mut service = serde_yaml::Mapping::new();
    service.insert(sv("image"), sv(image));
    let rp = if restart_policy.trim().is_empty() { "unless-stopped" } else { restart_policy };
    service.insert(sv("restart"), sv(rp));
    if !ports.is_empty() {
        let mut seq = serde_yaml::Sequence::new();
        for p in ports {
            let proto = if p.proto.is_empty() { "tcp".to_string() } else { p.proto.clone() };
            seq.push(sv(&format!("{}:{} /{}", p.host, p.container, proto).replace(" /", "/")));
        }
        service.insert(sv("ports"), serde_yaml::Value::Sequence(seq));
    }
    if !volumes.is_empty() {
        let mut seq = serde_yaml::Sequence::new();
        for v in volumes {
            seq.push(sv(&format!("{}:{}", v.host, v.container)));
        }
        service.insert(sv("volumes"), serde_yaml::Value::Sequence(seq));
    }
    if !env.is_empty() {
        let mut m = serde_yaml::Mapping::new();
        for e in env { m.insert(sv(&e.key), sv(&e.value)); }
        service.insert(sv("environment"), serde_yaml::Value::Mapping(m));
    }
    let mut services = serde_yaml::Mapping::new();
    services.insert(sv(name), serde_yaml::Value::Mapping(service));
    let mut root = serde_yaml::Mapping::new();
    root.insert(sv("services"), serde_yaml::Value::Mapping(services));
    serde_yaml::to_string(&serde_yaml::Value::Mapping(root)).unwrap_or_else(|_| "services: {}\n".into())
}
fn sv(s: &str) -> serde_yaml::Value { serde_yaml::Value::String(s.to_string()) }

pub fn count_services(yaml: &str) -> usize {
    if let Ok(v) = serde_yaml::from_str::<serde_yaml::Value>(yaml) {
        if let Some(s) = v.get("services").and_then(|x| x.as_mapping()) { return s.len(); }
    }
    0
}

pub fn stack_dir(state: &AppState, name: &str) -> PathBuf {
    state.config.stacks_dir.join(name)
}

pub fn save_stack(state: &AppState, name: &str, engine: &str, owner: &str, yaml: &str) -> ApiResult<PathBuf> {
    validate_stack_name(name)?;
    let dir = stack_dir(state, name);
    std::fs::create_dir_all(&dir).map_err(|e| ApiErr::internal(e.to_string()))?;
    std::fs::write(dir.join("compose.yaml"), yaml).map_err(|e| ApiErr::internal(e.to_string()))?;
    let meta = StackMeta { engine: engine.to_string(), owner: owner.to_string() };
    let _ = std::fs::write(meta_path(&dir), serde_json::to_string(&meta).unwrap_or_default());
    Ok(dir)
}

pub fn read_meta(dir: &Path) -> StackMeta {
    if let Ok(s) = std::fs::read_to_string(meta_path(dir)) {
        if let Ok(m) = serde_json::from_str::<StackMeta>(&s) { return m; }
    }
    StackMeta { engine: "docker".into(), owner: "root".into() }
}

/// Run `<engine> compose` for a stack directory, hopping to the owning user
/// for rootless Podman stacks when needed.
pub async fn compose_cmd(state: &AppState, dir: &Path, engine: &str, owner: &str, args: &[&str]) -> String {
    compose_cmd_status(state, dir, engine, owner, args).await.0
}

/// Same as [`compose_cmd`], but also reports whether the command succeeded,
/// so callers can avoid claiming a deploy worked when the engine is absent
/// or `compose up` failed.
pub async fn compose_cmd_status(state: &AppState, dir: &Path, engine: &str, owner: &str, args: &[&str]) -> (String, bool) {
    let file = compose_file(dir).unwrap_or_else(|| dir.join("compose.yaml"));
    let bin = engine.to_string(); // docker | podman
    let mut full_args: Vec<String> = vec!["compose".into(), "-f".into(), file.to_string_lossy().into()];
    full_args.extend(args.iter().map(|s| s.to_string()));
    let arg_refs: Vec<&str> = full_args.iter().map(|s| s.as_str()).collect();

    let needs_hop = !util::is_root() && owner != "root" && util::current_uid() != util::uid_for_user(owner).unwrap_or(u32::MAX);
    let (out, err, ok) = if needs_hop {
        if let Some(uid) = util::uid_for_user(owner) {
            if let Some(sudo) = util::which("sudo") {
                let mut c = tokio::process::Command::new(sudo);
                c.arg("-n").arg("-u").arg(owner)
                    .env("XDG_RUNTIME_DIR", format!("/run/user/{uid}"))
                    .env("HOME", format!("/home/{owner}"))
                    .arg(&bin).args(&arg_refs);
                util::run_capture(&mut c, 120).await
            } else {
                run_direct(&bin, &arg_refs).await
            }
        } else { run_direct(&bin, &arg_refs).await }
    } else if util::is_root() && owner != "root" {
        // Running as root but stack belongs to a rootless user: hop via sudo/runuser if available.
        if let Some(uid) = util::uid_for_user(owner) {
            if let Some(sudo) = util::which("sudo") {
                let mut c = tokio::process::Command::new(sudo);
                c.arg("-n").arg("-u").arg(owner)
                    .env("XDG_RUNTIME_DIR", format!("/run/user/{uid}"))
                    .env("HOME", format!("/home/{owner}"))
                    .arg(&bin).args(&arg_refs);
                util::run_capture(&mut c, 120).await
            } else { run_direct(&bin, &arg_refs).await }
        } else { run_direct(&bin, &arg_refs).await }
    } else {
        run_direct(&bin, &arg_refs).await
    };
    let _ = state;
    if ok { (out, true) } else { (format!("{out}{err}"), false) }
}

async fn run_direct(bin: &str, args: &[&str]) -> (String, String, bool) {
    let mut c = tokio::process::Command::new(bin);
    c.args(args);
    util::run_capture(&mut c, 120).await
}

pub async fn list_stacks(state: &AppState) -> Vec<StackInfo> {
    let base = &state.config.stacks_dir;
    let mut out = Vec::new();
    let entries = match std::fs::read_dir(base) {
        Ok(e) => e,
        Err(_) => return out,
    };
    // Container statuses for stack state resolution
    let containers = crate::collectors::containers::list_containers(state).await;
    let mut names: Vec<PathBuf> = entries.filter_map(|e| e.ok().map(|e| e.path())).filter(|p| p.is_dir()).collect();
    names.sort();
    for dir in names {
        let Some(file) = compose_file(&dir) else { continue };
        let name = dir.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let yaml = std::fs::read_to_string(&file).unwrap_or_default();
        let meta = read_meta(&dir);
        let mine: Vec<&ContainerInfo> = containers.iter().filter(|c| c.stack.as_deref() == Some(name.as_str()) || c.name.starts_with(&name)).collect();
        let status = if mine.is_empty() {
            "stopped"
        } else if mine.iter().all(|c| c.state == "running") {
            "running"
        } else if mine.iter().any(|c| c.state == "running") {
            "partial"
        } else { "stopped" };
        out.push(StackInfo {
            services_count: count_services(&yaml),
            path: dir.to_string_lossy().into_owned(),
            name, engine: meta.engine, owner: meta.owner, status: status.to_string(), compose_yaml: yaml,
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn generate_valid_yaml() {
        let y = generate_compose_yaml("jellyfin", "lscr.io/linuxserver/jellyfin:latest",
            &[PortMapping { host: 8096, container: 8096, proto: "tcp".into() }],
            &[VolumeMapping { host: "/data/jf".to_string(), container: "/config".into() }],
            &[EnvVar { key: "TZ".into(), value: "Europe/Rome".into(), description: String::new() }],
            "unless-stopped");
        let v: serde_yaml::Value = serde_yaml::from_str(&y).unwrap();
        assert_eq!(v["services"]["jellyfin"]["image"].as_str(), Some("lscr.io/linuxserver/jellyfin:latest"));
        assert_eq!(count_services(&y), 1);
        assert!(y.contains("8096:8096/tcp"));
    }
    #[test]
    fn stack_name_validation() {
        assert!(validate_stack_name("media-stack").is_ok());
        assert!(validate_stack_name("../etc").is_err());
        assert!(validate_stack_name("a/b").is_err());
        assert!(validate_stack_name("").is_err());
    }
}
