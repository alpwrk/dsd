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
const COMPOSE_FILES: [&str; 4] = ["compose.yaml", "compose.yml", "docker-compose.yaml", "docker-compose.yml"];

fn compose_file(dir: &Path) -> Option<PathBuf> {
    for name in COMPOSE_FILES {
        let p = dir.join(name);
        if p.exists() { return Some(p); }
    }
    None
}

pub fn validate_stack_name(name: &str) -> ApiResult<()> {
    if name.is_empty() || name == "." || name.len() > 64 || name.contains("..") || name.contains('/') || name.contains('\\') {
        return Err(ApiErr::bad("invalid stack name"));
    }
    if !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.') {
        return Err(ApiErr::bad("stack name may only contain letters, digits, '-' '_' '.'"));
    }
    Ok(())
}

#[derive(Deserialize, Default, Clone, Copy)]
pub enum RemoveFiles {
    #[default]
    #[serde(rename = "false")]
    Keep,
    #[serde(rename = "compose")]
    Compose,
    #[serde(rename = "true")]
    All,
}

impl RemoveFiles {
    pub fn as_str(&self) -> &'static str {
        match self {
            RemoveFiles::Keep => "false",
            RemoveFiles::Compose => "compose",
            RemoveFiles::All => "true",
        }
    }
}

/// Bound user-visible command output: keep the front of the message, cap length.
fn short_output(output: &str) -> String {
    const MAX: usize = 500;
    let trimmed = output.trim();
    if trimmed.chars().count() <= MAX {
        trimmed.to_string()
    } else {
        format!("{}…", trimmed.chars().take(MAX).collect::<String>())
    }
}

/// Compose project names are normalized (lowercase, only [a-z0-9_-] kept) when
/// labeling containers created by real Compose; direct fallback deployments
/// label with the raw stack name. Down must therefore try both spellings.
fn normalize_project_name(name: &str) -> String {
    name.to_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .collect()
}

fn check_stack_dir(dir: &Path) -> ApiResult<()> {
    match dir.symlink_metadata() {
        Ok(meta) if meta.is_dir() => Ok(()),
        Ok(_) => Err(ApiErr::bad("expected a stack directory, not a file or symlink")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Err(ApiErr::not_found("stack not found")),
        Err(e) => Err(ApiErr::internal(e.to_string())),
    }
}

/// Deletes a stack. Returns `Some(warning)` only for the `All` escape hatch:
/// `remove_files=true` still removes the (stale) stack directory when
/// `compose down` fails — e.g. the engine is gone — so such stacks stay
/// deletable; the caller reports the warning and containers may be orphaned.
pub async fn delete_stack(state: &AppState, name: &str, files: RemoveFiles) -> ApiResult<Option<String>> {
    validate_stack_name(name)?;
    let dir = stack_dir(state, name);
    check_stack_dir(&dir)?;
    let file = compose_file(&dir).ok_or_else(|| ApiErr::not_found("stack configuration not found"))?;
    if !file.symlink_metadata().is_ok_and(|m| m.is_file()) {
        return Err(ApiErr::bad("expected a regular Compose file"));
    }
    let meta = read_meta(&dir);
    let (output, ok) = compose_cmd_status(state, &dir, &meta.engine, &meta.owner, &["down"]).await;
    let mut warning = None;
    if !ok {
        let detail = short_output(&output);
        if matches!(files, RemoveFiles::All) {
            warning = Some(format!("Compose down failed: {detail}"));
        } else {
            return Err(ApiErr::internal(format!("Compose down failed: {detail}")));
        }
    }

    check_stack_dir(&dir)?;
    match files {
        RemoveFiles::Keep => Ok(warning),
        RemoveFiles::All => std::fs::remove_dir_all(&dir)
            .map(|()| warning)
            .map_err(|e| ApiErr::internal(format!("Could not remove stack directory: {e}"))),
        RemoveFiles::Compose => {
            // Keep the active file until last so a failed cleanup can be retried.
            let alternatives = COMPOSE_FILES.iter().map(|name| dir.join(name)).filter(|p| p != &file);
            for path in alternatives.chain([meta_path(&dir), file.clone()]) {
                match std::fs::remove_file(&path) {
                    Ok(()) => (),
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
                    Err(e) => return Err(ApiErr::internal(format!("Could not remove {}: {e}", path.display()))),
                }
            }
            Ok(warning)
        }
    }
}

/// Fully qualify short image names (e.g. `caddy` -> `docker.io/library/caddy`)
/// so Podman doesn't need to prompt for a registry (fails without a TTY).
/// Docker Hardened Images (`dhi/*` or `docker.io/dhi/*`) live on `dhi.io`.
pub fn qualify_image(image: &str) -> String {
    let image = image.trim();
    if let Some(rest) = image.strip_prefix("docker.io/dhi/") {
        return format!("dhi.io/{rest}");
    }
    let first = image.split('/').next().unwrap_or("");
    let has_registry = image.contains('/') && (first.contains('.') || first.contains(':') || first == "localhost");
    if has_registry { return image.to_string(); }
    if let Some(rest) = image.strip_prefix("dhi/") {
        return format!("dhi.io/{rest}");
    }
    if image.contains('/') { format!("docker.io/{image}") } else { format!("docker.io/library/{image}") }
}

fn is_auth_pull_error(output: &str) -> bool {
    let lower = output.to_lowercase();
    lower.contains("requested access to the resource is denied")
        || lower.contains("pull access denied")
        || lower.contains("authentication required")
        || lower.contains("unauthorized")
}

fn format_pull_error(bin: &str, qualified: &str, raw: &str) -> String {
    let detail = raw.trim();
    if is_auth_pull_error(detail) && qualified.starts_with("dhi.io/") {
        format!(
            "pull failed for {qualified}: {detail}\nHint: Docker Hardened Images (dhi.io) require authentication. Run `{bin} login dhi.io` with a Docker account that has DHI access, or switch to a public image."
        )
    } else {
        format!("pull failed for {qualified}: {detail}")
    }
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
    service.insert(sv("image"), sv(&qualify_image(image)));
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

#[allow(dead_code)]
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

fn parse_bind_source(spec: &str, stack_dir: &Path) -> Option<PathBuf> {
    let spec = spec.trim();
    if spec.is_empty() {
        return None;
    }
    let src = spec.split(':').next()?.trim();
    if src.is_empty() || src.contains('$') {
        return None;
    }
    if src.starts_with('/') {
        Some(PathBuf::from(src))
    } else if src == "." || src == ".." || src.starts_with("./") || src.starts_with("../") {
        Some(stack_dir.join(src))
    } else {
        // Named volume (e.g. `pgdata:/var/lib/postgresql/data`).
        None
    }
}

pub fn bind_mount_host_paths(yaml: &str, stack_dir: &Path) -> Vec<PathBuf> {
    let Ok(doc) = serde_yaml::from_str::<serde_yaml::Value>(yaml) else {
        return Vec::new();
    };
    let Some(services) = doc.get("services").and_then(|v| v.as_mapping()) else {
        return Vec::new();
    };
    let mut paths: Vec<PathBuf> = Vec::new();
    for (_, svc) in services {
        let Some(vols) = svc.get("volumes").and_then(|v| v.as_sequence()) else {
            continue;
        };
        for v in vols {
            let candidate = if let Some(s) = v.as_str() {
                parse_bind_source(s, stack_dir)
            } else if let Some(m) = v.as_mapping() {
                let kind = m.get("type").and_then(|x| x.as_str()).unwrap_or("");
                if kind.eq_ignore_ascii_case("bind") {
                    m.get("source")
                        .and_then(|x| x.as_str())
                        .and_then(|s| parse_bind_source(s, stack_dir))
                } else {
                    None
                }
            } else {
                None
            };
            if let Some(p) = candidate {
                if !paths.iter().any(|seen| seen == &p) {
                    paths.push(p);
                }
            }
        }
    }
    paths
}

fn ensure_bind_mount_dirs(yaml: &str, stack_dir: &Path, owner: &str) {
    let should_chown = util::is_root() && owner != "root" && util::uid_for_user(owner).is_some();
    for path in bind_mount_host_paths(yaml, stack_dir) {
        if path.exists() {
            continue;
        }
        // Track newly created directories so we can hand ownership to rootless stack owners.
        let mut to_chown: Vec<PathBuf> = Vec::new();
        if should_chown {
            let mut cur = path.as_path();
            while !cur.exists() {
                if cur == Path::new("/") {
                    break;
                }
                to_chown.push(cur.to_path_buf());
                match cur.parent() {
                    Some(parent) => cur = parent,
                    None => break,
                }
            }
        }
        if let Err(e) = std::fs::create_dir_all(&path) {
            tracing::warn!(path = %path.display(), error = %e, "failed to create bind-mount host directory");
            continue;
        }
        if should_chown && !to_chown.is_empty() {
            for created in to_chown.into_iter().rev() {
                let _ = std::process::Command::new("chown")
                    .arg(owner)
                    .arg(&created)
                    .status();
            }
        }
    }
}

/// Same as [`compose_cmd`], but also reports whether the command succeeded,
/// so callers can avoid claiming a deploy worked when the engine is absent
/// or `compose up` failed.
pub async fn compose_cmd_status(state: &AppState, dir: &Path, engine: &str, owner: &str, args: &[&str]) -> (String, bool) {
    let file = compose_file(dir).unwrap_or_else(|| dir.join("compose.yaml"));
    if args.first() == Some(&"up") {
        if let Ok(yaml) = std::fs::read_to_string(&file) {
            ensure_bind_mount_dirs(&yaml, dir, owner);
        }
    }
    let bin = engine.to_string(); // docker | podman
    let mut full_args: Vec<String> = vec!["compose".into(), "-f".into(), file.to_string_lossy().into()];
    if dir.join(".env").is_file() {
        full_args.push("--env-file".into());
        full_args.push(dir.join(".env").to_string_lossy().into());
    }
    full_args.extend(args.iter().map(|s| s.to_string()));
    let arg_refs: Vec<&str> = full_args.iter().map(|s| s.as_str()).collect();

    let needs_hop = !util::is_root() && owner != "root" && util::current_uid() != util::uid_for_user(owner).unwrap_or(u32::MAX);
    let (out, err, ok) = if needs_hop {
        if let Some(uid) = util::uid_for_user(owner) {
            if let Some(sudo) = util::which("sudo") {
                let mut c = tokio::process::Command::new(sudo);
                c.current_dir(dir)
                    .arg("-n").arg("-u").arg(owner)
                    .env("XDG_RUNTIME_DIR", format!("/run/user/{uid}"))
                    .env("HOME", format!("/home/{owner}"))
                    .arg(&bin).args(&arg_refs);
                util::run_capture(&mut c, 600).await
            } else {
                run_direct_in(dir, &bin, &arg_refs).await
            }
        } else { run_direct_in(dir, &bin, &arg_refs).await }
    } else if util::is_root() && owner != "root" {
        // Running as root but stack belongs to a rootless user: hop via sudo/runuser if available.
        if let Some(uid) = util::uid_for_user(owner) {
            if let Some(sudo) = util::which("sudo") {
                let mut c = tokio::process::Command::new(sudo);
                c.current_dir(dir)
                    .arg("-n").arg("-u").arg(owner)
                    .env("XDG_RUNTIME_DIR", format!("/run/user/{uid}"))
                    .env("HOME", format!("/home/{owner}"))
                    .arg(&bin).args(&arg_refs);
                util::run_capture(&mut c, 600).await
            } else { run_direct_in(dir, &bin, &arg_refs).await }
        } else { run_direct_in(dir, &bin, &arg_refs).await }
    } else {
        run_direct_in(dir, &bin, &arg_refs).await
    };
    let _ = state;
    if ok {
        return (out, true);
    }
    let mut combined = format!("{out}{err}");
    let lower = combined.to_lowercase();
    // Docker without socket access (user not in the `docker` group): retry via `sudo -n`.
    if bin == "docker" && !util::is_root() && lower.contains("permission denied")
        && (lower.contains("docker daemon socket") || lower.contains("docker.sock"))
    {
        if let Some(sudo) = util::which("sudo") {
            let mut c = tokio::process::Command::new(sudo);
            c.arg("-n").arg("docker").args(&arg_refs);
            let (o2, e2, ok2) = util::run_capture(&mut c, 600).await;
            if ok2 { return (o2, true); }
            combined = format!("{combined}\n[sudo retry] {o2}{e2}");
        }
    }
    // Legacy standalone docker-compose (v1) when the `docker compose` plugin is missing.
    if bin == "docker" && util::which("docker-compose").is_some()
        && (lower.contains("is not a docker command") || lower.contains("unknown command")
            || lower.contains("unknown shorthand flag"))
    {
        let mut c = tokio::process::Command::new("docker-compose");
        c.args(&arg_refs[1..]);
        let (o2, e2, ok2) = util::run_capture(&mut c, 600).await;
        if ok2 { return (o2, true); }
        combined = format!("{combined}\n[docker-compose retry] {o2}{e2}");
    }
    // Pure Podman (e.g. Rocky Linux 10 / Podman 6 without podman-compose or docker-compose)
    // fails with "looking up compose provider failed". Fall back cleanly to direct
    // `<engine> run` / `<engine> rm` for services defined in compose.yaml.
    let missing_compose = combined.contains("looking up compose provider failed")
        || combined.contains("is not a docker command")
        || combined.contains("unknown command")
        || combined.contains("unknown shorthand flag")
        || combined.contains("compose: command not found")
        // A missing env file or socket during down is not a missing Compose provider.
        || (args.first() != Some(&"down") && combined.contains("No such file or directory"));
    if missing_compose && util::which(&bin).is_some() {
        let stack_name = dir
            .file_name()
            .map(|s| s.to_string_lossy().into_owned())
            .unwrap_or_else(|| "stack".into());
        let yaml = std::fs::read_to_string(&file).unwrap_or_default();
        if let Some(res) = direct_compose_fallback(&bin, owner, &stack_name, &yaml, args).await {
            return res;
        }
    }
    (combined, false)
}

async fn run_for_owner(bin: &str, owner: &str, args: &[String]) -> (String, String, bool) {
    let arg_refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
    if owner != "root" && util::current_uid() != util::uid_for_user(owner).unwrap_or(u32::MAX) {
        if let (Some(uid), Some(sudo)) = (util::uid_for_user(owner), util::which("sudo")) {
            let mut c = tokio::process::Command::new(sudo);
            c.arg("-n")
                .arg("-u")
                .arg(owner)
                .env("XDG_RUNTIME_DIR", format!("/run/user/{uid}"))
                .env("HOME", format!("/home/{owner}"))
                .arg(bin)
                .args(&arg_refs);
            return util::run_capture(&mut c, 600).await;
        }
    }
    let mut c = tokio::process::Command::new(bin);
    c.args(&arg_refs);
    util::run_capture(&mut c, 180).await
}

async fn direct_compose_fallback(
    bin: &str,
    owner: &str,
    stack_name: &str,
    yaml: &str,
    args: &[&str],
) -> Option<(String, bool)> {
    let doc: serde_yaml::Value = serde_yaml::from_str(yaml).ok()?;
    let services = doc.get("services")?.as_mapping()?;
    let cmd = args.first().copied().unwrap_or("");
    let mut log = Vec::new();
    match cmd {
        "up" => {
            for (svc_key, svc_val) in services {
                let svc_name = svc_val
                    .get("container_name")
                    .and_then(|v| v.as_str())
                    .or_else(|| svc_key.as_str())
                    .unwrap_or(stack_name);
                let image = match svc_val.get("image").and_then(|v| v.as_str()) {
                    Some(i) if !i.is_empty() => i,
                    _ => return Some((format!("service '{svc_name}' is missing an image field"), false)),
                };
                let qualified = qualify_image(image);
                // Pull image first (best-effort so local images still work).
                let (po, pe, pok) = run_for_owner(bin, owner, &["pull".into(), qualified.clone()]).await;
                if !pok {
                    let pull_err = format!("{po}{pe}");
                    let (_, _, has_local) = run_for_owner(bin, owner, &["image".into(), "inspect".into(), qualified.clone()]).await;
                    if !has_local {
                        return Some((format_pull_error(bin, &qualified, &pull_err), false));
                    }
                    log.push(format!("pull warning for {qualified}: {pull_err}"));
                }
                // Remove existing container of the same name so edits/redeploys replace cleanly.
                let _ = run_for_owner(bin, owner, &["rm".into(), "-f".into(), svc_name.into()]).await;
                let mut run_args: Vec<String> = vec![
                    "run".into(),
                    "-d".into(),
                    "--name".into(),
                    svc_name.into(),
                    "--label".into(),
                    format!("com.docker.compose.project={stack_name}"),
                ];
                if let Some(restart) = svc_val.get("restart").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                    run_args.push("--restart".into());
                    run_args.push(restart.into());
                }
                if let Some(ports) = svc_val.get("ports").and_then(|v| v.as_sequence()) {
                    for p in ports {
                        if let Some(ps) = p.as_str() {
                            run_args.push("-p".into());
                            run_args.push(ps.into());
                        } else if let Some(pm) = p.as_mapping() {
                            let target = pm.get("target").and_then(|x| x.as_u64());
                            let published = pm.get("published").and_then(|x| x.as_u64().or_else(|| x.as_str()?.parse().ok()));
                            let proto = pm.get("protocol").and_then(|x| x.as_str()).unwrap_or("tcp");
                            if let (Some(pubp), Some(tgt)) = (published, target) {
                                run_args.push("-p".into());
                                run_args.push(format!("{pubp}:{tgt}/{proto}"));
                            }
                        }
                    }
                }
                if let Some(vols) = svc_val.get("volumes").and_then(|v| v.as_sequence()) {
                    for v in vols {
                        if let Some(vs) = v.as_str() {
                            run_args.push("-v".into());
                            run_args.push(vs.into());
                        }
                    }
                }
                if let Some(env_val) = svc_val.get("environment") {
                    if let Some(map) = env_val.as_mapping() {
                        for (k, val) in map {
                            if let Some(ks) = k.as_str() {
                                let vs = val.as_str().map(|s| s.to_string()).unwrap_or_else(|| serde_yaml::to_string(val).unwrap_or_default().trim().to_string());
                                run_args.push("-e".into());
                                run_args.push(format!("{ks}={vs}"));
                            }
                        }
                    } else if let Some(seq) = env_val.as_sequence() {
                        for item in seq {
                            if let Some(s) = item.as_str() {
                                run_args.push("-e".into());
                                run_args.push(s.into());
                            }
                        }
                    }
                }
                run_args.push(qualified);
                let (ro, re, rok) = run_for_owner(bin, owner, &run_args).await;
                if !rok {
                    return Some((format!("{}{}", log.join("\n"), format!("\n{ro}{re}")).trim().to_string(), false));
                }
                log.push(format!("started {svc_name} via {bin} run ({})", ro.trim()));
            }
            Some((log.join("\n"), true))
        }
        "down" => {
            // Direct deployments carry the project label. A service name alone
            // could refer to an unrelated container when the stack is already down.
            // Try the raw stack name (direct deployments) and Compose's
            // normalized project name (real Compose deployments), deduped.
            let normalized = normalize_project_name(stack_name);
            let mut projects = vec![stack_name.to_string()];
            if normalized != stack_name { projects.push(normalized); }
            let mut ids: Vec<String> = Vec::new();
            for project in &projects {
                let (found, err, ok) = run_for_owner(bin, owner, &[
                    "ps".into(), "-aq".into(), "--filter".into(),
                    format!("label=com.docker.compose.project={project}"),
                ]).await;
                if !ok { return Some((format!("{found}{err}"), false)); }
                for id in found.split_whitespace() {
                    if !ids.iter().any(|seen| seen == id) { ids.push(id.to_string()); }
                }
            }
            for id in &ids {
                let (out, err, ok) = run_for_owner(bin, owner, &["rm".into(), "-f".into(), id.clone()]).await;
                if !ok { return Some((format!("{out}{err}"), false)); }
                log.push(format!("removed {id}"));
            }
            Some((log.join("\n"), true))
        }
        _ => None,
    }
}

async fn run_direct_in(dir: &Path, bin: &str, args: &[&str]) -> (String, String, bool) {
    let mut c = tokio::process::Command::new(bin);
    c.current_dir(dir).args(args);
    util::run_capture(&mut c, 600).await
}

pub fn extract_services(yaml: &str) -> Vec<String> {
    if let Ok(v) = serde_yaml::from_str::<serde_yaml::Value>(yaml) {
        if let Some(s) = v.get("services").and_then(|x| x.as_mapping()) {
            return s
                .keys()
                .filter_map(|k| k.as_str().map(|s| s.to_string()))
                .collect();
        }
    }
    Vec::new()
}

pub fn read_env(state: &AppState, name: &str, redact: bool) -> ApiResult<String> {
    validate_stack_name(name)?;
    let dir = stack_dir(state, name);
    check_stack_dir(&dir)?;
    let path = dir.join(".env");
    let raw = match std::fs::read_to_string(&path) {
        Ok(s) => s,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(ApiErr::internal(e.to_string())),
    };
    if !redact {
        return Ok(raw);
    }
    let masked: Vec<String> = raw
        .lines()
        .map(|line| {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                return line.to_string();
            }
            if let Some((k, _)) = line.split_once('=') {
                format!("{k}=••••••••")
            } else {
                line.to_string()
            }
        })
        .collect();
    Ok(masked.join("\n"))
}

pub fn write_env(state: &AppState, name: &str, content: &str) -> ApiResult<()> {
    validate_stack_name(name)?;
    let dir = stack_dir(state, name);
    check_stack_dir(&dir)?;
    // Validate non-empty, non-comment lines contain '='
    for (i, line) in content.lines().enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let Some((k, _)) = trimmed.split_once('=') else {
            return Err(ApiErr::bad(&format!("invalid .env line {}: expected KEY=VALUE", i + 1)));
        };
        let key = k.trim();
        if key.is_empty() || !key.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
            return Err(ApiErr::bad(&format!("invalid .env key on line {}: {key}", i + 1)));
        }
    }
    let path = dir.join(".env");
    std::fs::write(&path, content).map_err(|e| ApiErr::internal(e.to_string()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

pub async fn stack_action(
    state: &AppState,
    name: &str,
    action: &str,
    service: Option<&str>,
) -> ApiResult<(String, bool)> {
    validate_stack_name(name)?;
    let dir = stack_dir(state, name);
    check_stack_dir(&dir)?;
    let meta = read_meta(&dir);
    let mut args: Vec<&str> = match action {
        "start" => vec!["up", "-d"],
        "stop" => vec!["stop"],
        "restart" => vec!["restart"],
        "pull" => vec!["pull"],
        "down" => vec!["down"],
        _ => return Err(ApiErr::bad("unsupported stack action")),
    };
    if let Some(svc) = service.map(str::trim).filter(|s| !s.is_empty()) {
        if !svc.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')) {
            return Err(ApiErr::bad("invalid service name"));
        }
        if action == "down" {
            return Err(ApiErr::bad("down cannot target a single service"));
        }
        args.push(svc);
    }
    Ok(compose_cmd_status(state, &dir, &meta.engine, &meta.owner, &args).await)
}

pub fn container_belongs_to_stack(c: &ContainerInfo, stack_name: &str) -> bool {
    let normalized = normalize_project_name(stack_name);
    match c.stack.as_deref() {
        Some(st) => st == stack_name || st == normalized,
        None => false,
    }
}

pub async fn list_stacks(state: &AppState) -> Vec<StackInfo> {
    let base = &state.config.stacks_dir;
    let mut out = Vec::new();
    let entries = match std::fs::read_dir(base) {
        Ok(e) => e,
        Err(_) => return out,
    };
    let containers = crate::collectors::containers::list_containers(state).await;
    let mut names: Vec<PathBuf> = entries.filter_map(|e| e.ok().map(|e| e.path())).filter(|p| p.is_dir()).collect();
    names.sort();
    for dir in names {
        let Some(file) = compose_file(&dir) else { continue };
        let name = dir.file_name().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let yaml = std::fs::read_to_string(&file).unwrap_or_default();
        let meta = read_meta(&dir);
        let mine: Vec<&ContainerInfo> = containers
            .iter()
            .filter(|c| container_belongs_to_stack(c, &name))
            .collect();
        let container_count = mine.len();
        let running_count = mine.iter().filter(|c| c.state == "running").count();
        let unhealthy_count = mine.iter().filter(|c| c.health.as_deref() == Some("unhealthy")).count();
        let update_available = mine.iter().any(|c| c.update_available);
        let status = if mine.is_empty() {
            "stopped"
        } else if running_count == container_count {
            "running"
        } else if running_count > 0 {
            "partial"
        } else {
            "stopped"
        };
        let services = extract_services(&yaml);
        out.push(StackInfo {
            services_count: services.len(),
            path: dir.to_string_lossy().into_owned(),
            name,
            engine: meta.engine,
            owner: meta.owner,
            status: status.to_string(),
            compose_yaml: yaml,
            running_count,
            container_count,
            unhealthy_count,
            update_available,
            has_env_file: dir.join(".env").is_file(),
            services,
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn qualifies_short_image_names() {
        assert_eq!(qualify_image("caddy:latest"), "docker.io/library/caddy:latest");
        assert_eq!(qualify_image("jellyfin/jellyfin:latest"), "docker.io/jellyfin/jellyfin:latest");
        assert_eq!(qualify_image("dhi/nextcloud:latest"), "dhi.io/nextcloud:latest");
        assert_eq!(qualify_image("docker.io/dhi/nextcloud:latest"), "dhi.io/nextcloud:latest");
        assert_eq!(qualify_image("dhi.io/nextcloud:latest"), "dhi.io/nextcloud:latest");
        assert_eq!(qualify_image("ghcr.io/immich-app/immich-server:release"), "ghcr.io/immich-app/immich-server:release");
        assert_eq!(qualify_image("localhost/foo:1"), "localhost/foo:1");
        assert_eq!(qualify_image("registry:5000/foo"), "registry:5000/foo");
    }
    #[test]
    fn pull_error_detection_and_hint() {
        let denied = "Error: reading manifest latest in dhi.io/nextcloud: requested access to the resource is denied";
        assert!(is_auth_pull_error(denied));
        assert!(!is_auth_pull_error("Error: connection refused"));
        let msg = format_pull_error("podman", "dhi.io/nextcloud:latest", denied);
        assert!(msg.contains("podman login dhi.io"));
        assert!(msg.contains("pull failed for dhi.io/nextcloud:latest"));
        let plain = format_pull_error("podman", "docker.io/library/nextcloud:latest", "network timeout");
        assert!(!plain.contains("dhi.io"));
    }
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
        assert!(validate_stack_name(".").is_err());
    }
    #[test]
    fn extracts_and_creates_bind_mount_dirs() {
        let dir = tempfile::tempdir().unwrap();
        let stack_dir = dir.path().join("stack");
        std::fs::create_dir_all(&stack_dir).unwrap();
        let abs_data = dir.path().join("nextcloud/data");
        let yaml = format!(
            r#"
services:
  nextcloud:
    image: docker.io/library/nextcloud:latest
    volumes:
      - {}:/var/www/html
      - ./config:/config:ro
      - named_vol:/var/lib/data
      - ${{DATA_DIR}}:/skip
      - type: bind
        source: ./extra
        target: /extra
      - type: volume
        source: other_vol
        target: /other
"#,
            abs_data.display()
        );
        let paths = bind_mount_host_paths(&yaml, &stack_dir);
        assert_eq!(paths, vec![abs_data.clone(), stack_dir.join("./config"), stack_dir.join("./extra")]);
        ensure_bind_mount_dirs(&yaml, &stack_dir, "root");
        assert!(abs_data.is_dir());
        assert!(stack_dir.join("config").is_dir());
        assert!(stack_dir.join("extra").is_dir());
    }
    #[cfg(unix)]
    #[tokio::test]
    async fn fake_env_direct_fallback_creates_dirs_and_guards_pull() {
        use std::os::unix::fs::PermissionsExt;

        let dir = tempfile::tempdir().unwrap();
        let fake_bin = dir.path().join("fake-engine");
        let log_file = dir.path().join("calls.log");
        // Fake engine simulating pure Podman (no compose provider) and strict statfs on -v host dirs.
        let script = r#"#!/usr/bin/env bash
set -e
echo "$*" >> "$FAKE_ENGINE_LOG"
case "$1" in
  compose)
    echo "Error: looking up compose provider failed" >&2
    exit 125
    ;;
  pull)
    img="$2"
    if [[ "$img" == *"dhi.io/nextcloud"* ]]; then
      echo "Error: reading manifest latest in dhi.io/nextcloud: requested access to the resource is denied" >&2
      exit 125
    fi
    if [[ "$img" == *"local-only"* ]]; then
      echo "Error: connection refused" >&2
      exit 125
    fi
    echo "Pulled $img"
    exit 0
    ;;
  image)
    if [[ "$2" == "inspect" && "$3" == *"local-only"* ]]; then
      exit 0
    fi
    exit 1
    ;;
  rm)
    exit 0
    ;;
  run)
    prev=""
    for arg in "$@"; do
      if [[ "$prev" == "-v" ]]; then
        host="${arg%%:*}"
        if [[ "$host" == /* ]]; then
          if [[ ! -d "$host" ]]; then
            echo "Error: statfs $host: no such file or directory" >&2
            exit 125
          fi
        fi
      fi
      prev="$arg"
    done
    echo "fake-container-id-123"
    exit 0
    ;;
esac
exit 1
"#;
        std::fs::write(&fake_bin, script).unwrap();
        let mut perms = std::fs::metadata(&fake_bin).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&fake_bin, perms).unwrap();

        let stack_dir = dir.path().join("stacks/nextcloud");
        std::fs::create_dir_all(&stack_dir).unwrap();
        let missing_abs = dir.path().join("opt/stacks/nextcloud/data");
        assert!(!missing_abs.exists());

        let yaml_ok = format!(
            "services:\n  nextcloud:\n    image: library/nextcloud:latest\n    volumes:\n      - {}:/var/www/html\n      - ./cfg:/config:ro\n",
            missing_abs.display()
        );
        std::fs::write(stack_dir.join("compose.yaml"), &yaml_ok).unwrap();

        // Point FAKE_ENGINE_LOG and run direct_compose_fallback + ensure_bind_mount_dirs directly
        // so we don't mutate process-global PATH across parallel tests.
        std::env::set_var("FAKE_ENGINE_LOG", &log_file);
        ensure_bind_mount_dirs(&yaml_ok, &stack_dir, "root");
        assert!(missing_abs.is_dir(), "missing absolute bind-mount dir should be created");
        assert!(stack_dir.join("cfg").is_dir(), "missing relative bind-mount dir should be created");

        let bin_str = fake_bin.to_string_lossy().into_owned();
        let (out, ok) = direct_compose_fallback(&bin_str, "root", "nextcloud", &yaml_ok, &["up", "-d"]).await.unwrap();
        assert!(ok, "expected fake deploy to succeed, got: {out}");
        assert!(out.contains("fake-container-id-123"));

        // Case 2: DHI auth failure without local image must stop before rm/run and include login hint.
        std::fs::write(&log_file, "").unwrap();
        let missing_dhi = dir.path().join("opt/stacks/dhi-app/data");
        let yaml_dhi = format!(
            "services:\n  app:\n    image: dhi/nextcloud:latest\n    volumes:\n      - {}:/var/www/html\n",
            missing_dhi.display()
        );
        ensure_bind_mount_dirs(&yaml_dhi, &stack_dir, "root");
        assert!(missing_dhi.is_dir());
        let (out, ok) = direct_compose_fallback(&bin_str, "root", "dhi-app", &yaml_dhi, &["up", "-d"]).await.unwrap();
        assert!(!ok, "expected DHI pull failure");
        assert!(out.contains("login dhi.io"), "expected dhi.io hint, got: {out}");
        let calls = std::fs::read_to_string(&log_file).unwrap();
        assert!(!calls.contains("\nrm ") && !calls.contains("\nrun "), "should not run rm/run after uncached pull failure:\n{calls}");

        // Case 3: Pull failure when image EXISTS locally should warn and still start container.
        std::fs::write(&log_file, "").unwrap();
        let missing_local = dir.path().join("opt/stacks/local-app/data");
        let yaml_local = format!(
            "services:\n  app:\n    image: local-only:1\n    volumes:\n      - {}:/data\n",
            missing_local.display()
        );
        ensure_bind_mount_dirs(&yaml_local, &stack_dir, "root");
        assert!(missing_local.is_dir());
        let (out, ok) = direct_compose_fallback(&bin_str, "root", "local-app", &yaml_local, &["up", "-d"]).await.unwrap();
        assert!(ok, "expected cached local image fallback to succeed, got: {out}");
        assert!(out.contains("pull warning"));
        assert!(out.contains("fake-container-id-123"));
    }
    #[test]
    fn project_name_normalization_and_short_output() {
        assert_eq!(normalize_project_name("My_App.1"), "my_app1");
        assert_eq!(normalize_project_name("demo"), "demo");
        assert_eq!(short_output("  boom\n"), "boom");
        let long = short_output(&"x".repeat(600));
        assert!(long.chars().count() == 501 && long.ends_with('…'));
    }
}
