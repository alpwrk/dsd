use crate::auth::{ApiErr, ApiResult};
use crate::collectors::containers;
use crate::models::*;
use crate::state::AppState;
use crate::util;

/// Parse an OCI image reference into (registry, repository, tag, digest).
/// Docker Hub short names (`nginx`, `library/nginx`, `user/img`) map to
/// `docker.io` (with `library/` prefix when no namespace is given).
pub fn parse_image_ref(input: &str) -> (String, String, String, Option<String>) {
    let (without_digest, digest) = match input.split_once('@') {
        Some((a, d)) => (a.to_string(), Some(d.to_string())),
        None => (input.to_string(), None),
    };
    let (name_part, tag) = match without_digest.rsplit_once(':') {
        // Only treat ':' as tag separator if it comes after the last '/'
        Some((n, t)) if !n.contains(':') || without_digest.rfind(':').unwrap() > without_digest.rfind('/').unwrap_or(0) => {
            // Ensure the colon is not a registry port (i.e. after last slash)
            if without_digest.rfind(':').unwrap() > without_digest.rfind('/').unwrap_or(0) {
                (n.to_string(), t.to_string())
            } else { (without_digest.clone(), "latest".to_string()) }
        }
        _ => (without_digest.clone(), "latest".to_string()),
    };
    let parts: Vec<&str> = name_part.split('/').collect();
    let first = parts.first().copied().unwrap_or("");
    let looks_like_registry = first.contains('.') || first.contains(':') || first == "localhost";
    if looks_like_registry && parts.len() >= 2 {
        (first.to_string(), parts[1..].join("/"), tag, digest)
    } else if parts.len() == 1 {
        ("docker.io".into(), format!("library/{name_part}"), tag, digest)
    } else {
        ("docker.io".into(), name_part, tag, digest)
    }
}

fn registry_base(registry: &str) -> String {
    match registry {
        "docker.io" => "https://registry-1.docker.io".into(),
        "index.docker.io" => "https://registry-1.docker.io".into(),
        r => format!("https://{r}"),
    }
}

const ACCEPTS: &str = "application/vnd.oci.image.index.v1+json, application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.docker.distribution.manifest.v2+json";

async fn fetch_token(state: &AppState, realm: &str, service: &str, scope: &str) -> Option<String> {
    let url = format!("{}?service={}&scope={}", realm, urlencoding(service), urlencoding(scope));
    let resp = state.http.get(&url).send().await.ok()?;
    let v: serde_json::Value = resp.json().await.ok()?;
    v.get("token").or_else(|| v.get("access_token")).and_then(|x| x.as_str()).map(|s| s.to_string())
}
fn urlencoding(s: &str) -> String {
    s.replace('%', "%25").replace(' ', "%20").replace(':', "%3A").replace('/', "%2F")
}

/// HEAD /v2/<repo>/manifests/<tag|digest> against an OCI registry, handling
/// the Bearer-token challenge used by Docker Hub / GHCR / LSCR / Quay.
pub async fn remote_digest(state: &AppState, image: &str) -> Option<String> {
    let (registry, repo, tag, digest) = parse_image_ref(image);
    let reference = digest.clone().unwrap_or(tag.clone());
    let base = registry_base(&registry);
    let url = format!("{base}/v2/{repo}/manifests/{reference}");

    let resp = state.http.head(&url).header("Accept", ACCEPTS).send().await.ok()?;
    if resp.status().is_success() {
        return resp.headers().get("docker-content-digest").and_then(|h| h.to_str().ok()).map(|s| s.to_string());
    }
    if resp.status() == reqwest::StatusCode::UNAUTHORIZED {
        let challenge = resp.headers().get("www-authenticate").and_then(|h| h.to_str().ok()).unwrap_or("").to_string();
        let (mut realm, mut service, mut scope) = (String::new(), String::new(), String::new());
        for part in challenge.split(',') {
            let part = part.trim();
            if let Some(v) = part.strip_prefix("realm=").or_else(|| part.strip_prefix("Bearer realm=")) {
                realm = v.trim_matches('"').to_string();
            } else if let Some(v) = part.strip_prefix("service=") {
                service = v.trim_matches('"').to_string();
            } else if let Some(v) = part.strip_prefix("scope=") {
                scope = v.trim_matches('"').to_string();
            }
        }
        if realm.is_empty() {
            // Well-known token endpoints
            realm = match registry.as_str() {
                "ghcr.io" => "https://ghcr.io/token".into(),
                "lscr.io" => "https://lscr.io/token".into(),
                "quay.io" => "https://quay.io/v2/auth".into(),
                _ => "https://auth.docker.io/token".into(),
            };
            if service.is_empty() { service = if registry == "docker.io" { "registry.docker.io".into() } else { registry.clone() }; }
        }
        if scope.is_empty() { scope = format!("repository:{repo}:pull"); }
        if let Some(token) = fetch_token(state, &realm, &service, &scope).await {
            if let Ok(resp2) = state.http.head(&url).header("Accept", ACCEPTS).bearer_auth(&token).send().await {
                if resp2.status().is_success() {
                    return resp2.headers().get("docker-content-digest").and_then(|h| h.to_str().ok()).map(|s| s.to_string());
                }
            }
        }
    }
    None
}

pub fn detect_package_manager() -> Option<String> {
    for (bin, name) in [("apt", "apt"), ("dnf", "dnf"), ("pacman", "pacman"), ("apk", "apk")] {
        if util::which(bin).is_some() { return Some(name.into()); }
    }
    None
}

pub async fn host_packages(state: &AppState) -> HostPackages {
    let manager = detect_package_manager();
    let mut pending = 0u32;
    // Best-effort quick counts; failures simply report 0.
    match manager.as_deref() {
        Some("pacman") => {
            let (out, _, _ok) = util::run_program("pacman", &["-Qu"], 8).await;
            pending = out.lines().filter(|l| !l.trim().is_empty()).count() as u32;
        }
        Some("apt") => {
            let mut c = tokio::process::Command::new("apt");
            c.args(["list", "--upgradable"]);
            let (out, _, _ok) = util::run_capture(&mut c, 20).await;
            pending = out.lines().skip(1).filter(|l| l.contains('/')).count() as u32;
        }
        _ => {}
    }
    let _ = state;
    HostPackages { manager, pending_count: pending, checked_at: Some(now_rfc3339()) }
}

pub async fn build_updates(state: &AppState, check_remote: bool) -> Vec<UpdateInfo> {
    let containers = containers::list_containers(state).await;
    let mut out = Vec::new();
    for c in &containers {
        let cached = state.db.updates_for(&c.runtime_id, &c.id);
        let (mut avail, mut local, mut remote, mut checked) = match &cached {
            Some((u, l, r)) => (*u, l.clone(), r.clone(), None),
            None => (false, None, None, None),
        };
        // list API: ImageID is the local digest-ish identifier
        if local.is_none() {
            local = None; // filled below if check runs
        }
        if check_remote {
            remote = remote_digest(state, &c.image).await;
            // Try to get a local digest via inspect
            if let Ok(info) = inspect_image_digest(state, &c.runtime_id, &c.id).await {
                local = Some(info);
            }
            avail = match (&local, &remote) {
                (Some(l), Some(r)) => normalize_digest(l) != normalize_digest(r),
                _ => false,
            };
            checked = Some(now_rfc3339());
            let ui = UpdateInfo {
                runtime_id: c.runtime_id.clone(), container_id: c.id.clone(), name: c.name.clone(),
                image: c.image.clone(), engine: c.engine.clone(),
                local_digest: local.clone(), remote_digest: remote.clone(),
                update_available: avail, checked_at: checked.clone(),
            };
            state.db.put_update(&ui);
            out.push(ui);
        } else {
            // Use cached checked_at if present via list (best effort: leave None when never checked)
            if cached.is_some() { checked = state.db.list_updates().into_iter().find(|u| u.runtime_id == c.runtime_id && u.container_id == c.id).and_then(|u| u.checked_at); }
            out.push(UpdateInfo {
                runtime_id: c.runtime_id.clone(), container_id: c.id.clone(), name: c.name.clone(),
                image: c.image.clone(), engine: c.engine.clone(),
                local_digest: local, remote_digest: remote, update_available: avail, checked_at: checked,
            });
        }
    }
    out
}

fn normalize_digest(d: &str) -> String {
    d.trim().trim_start_matches("sha256:").to_string()
}

async fn inspect_image_digest(state: &AppState, runtime_id: &str, container_id: &str) -> ApiResult<String> {
    let rt = containers::resolve_runtime(state, runtime_id).await?;
    let path = format!("/containers/{}/json", containers::enc(container_id));
    let (status, body) = containers::unix_request(&rt.socket, "GET", &path, None).await.map_err(|e| ApiErr::internal(e))?;
    if !(200..300).contains(&status) { return Err(ApiErr::internal(format!("inspect HTTP {status}"))); }
    let v: serde_json::Value = serde_json::from_slice(&body).map_err(|e| ApiErr::internal(e.to_string()))?;
    let digest = v.get("Image").and_then(|x| x.as_str())
        .or_else(|| v.get("Config").and_then(|c| c.get("Image")).and_then(|x| x.as_str()))
        .unwrap_or("")
        .to_string();
    Ok(digest)
}

pub async fn apply_update(state: &AppState, runtime_id: &str, container_id: &str) -> ApiResult<Message> {
    // Find the container to learn its image, pull the new image, restart it.
    let containers_now = containers::list_containers(state).await;
    let c = containers_now.iter().find(|c| c.runtime_id == runtime_id && (c.id == container_id || c.id.starts_with(container_id) || container_id.starts_with(&c.id)))
        .ok_or_else(|| ApiErr::not_found("container not found"))?
        .clone();
    let rt = containers::resolve_runtime(state, runtime_id).await?;
    let (registry_image, _repo, tag, _d) = parse_image_ref(&c.image);
    let _ = registry_image;
    let pull_path = format!("/images/create?fromImage={}&tag={}", urlencoding(&c.image.rsplit(':').next().unwrap_or(&c.image)), urlencoding(&tag));
    let (status, body) = containers::unix_request(&rt.socket, "POST", &pull_path, None).await.map_err(|e| ApiErr::internal(e))?;
    if !(200..300).contains(&status) {
        return Err(ApiErr::internal(format!("pull HTTP {status}: {}", String::from_utf8_lossy(&body))));
    }
    // If the container is part of a compose stack, prefer stack redeploy.
    if let Some(stack) = &c.stack {
        let dir = state.config.stacks_dir.join(stack);
        let meta = crate::compose::read_meta(&dir);
        let _ = crate::compose::compose_cmd(state, &dir, &meta.engine, &meta.owner, &["up", "-d"]).await;
    } else {
        containers::container_action(state, runtime_id, &c.id, "restart").await?;
    }
    state.db.audit("operator", "update-apply", &format!("{runtime_id}/{container_id}"));
    Ok(Message { ok: true, message: Some(format!("updated {}", c.name)) })
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct Message { pub ok: bool, #[serde(skip_serializing_if = "Option::is_none")] pub message: Option<String> }

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn parse_refs() {
        assert_eq!(parse_image_ref("nginx"), ("docker.io".into(), "library/nginx".into(), "latest".into(), None));
        assert_eq!(parse_image_ref("nginx:1.27"), ("docker.io".into(), "library/nginx".into(), "1.27".into(), None));
        assert_eq!(parse_image_ref("jellyfin/jellyfin:latest"), ("docker.io".into(), "jellyfin/jellyfin".into(), "latest".into(), None));
        assert_eq!(parse_image_ref("lscr.io/linuxserver/jellyfin:latest"), ("lscr.io".into(), "linuxserver/jellyfin".into(), "latest".into(), None));
        assert_eq!(parse_image_ref("ghcr.io/home-assistant/home-assistant:stable"), ("ghcr.io".into(), "home-assistant/home-assistant".into(), "stable".into(), None));
        assert_eq!(parse_image_ref("localhost:5000/myimg:v2"), ("localhost:5000".into(), "myimg".into(), "v2".into(), None));
        assert_eq!(parse_image_ref("quay.io/org/img@sha256:abc"), ("quay.io".into(), "org/img".into(), "latest".into(), Some("sha256:abc".into())));
    }
}
