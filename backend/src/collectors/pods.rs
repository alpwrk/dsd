//! Podman pods: list via the libpod API over each Podman runtime's Unix
//! socket, and create / edit / start-stop-remove via the libpod API or the
//! `podman pod` CLI (with a user hop for rootless runtimes).

use crate::auth::{ApiErr, ApiResult};
use crate::collectors::containers as cont;
use crate::models::RuntimeInfo;
use crate::state::AppState;
use crate::util;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PodContainerInfo {
    pub id: String,
    pub name: String,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct PodInfo {
    pub id: String,
    pub name: String,
    pub status: String,
    pub runtime_id: String,
    pub owner: String,
    pub created: String,
    pub infra_id: String,
    pub ports: Vec<String>,
    pub labels: HashMap<String, String>,
    pub containers: Vec<PodContainerInfo>,
}

// ---------------- pure parsing / validation helpers ----------------

fn str_field<'a>(v: &'a Value, keys: &[&str]) -> Option<&'a str> {
    keys.iter().find_map(|k| v.get(*k).and_then(|x| x.as_str()))
}

/// Stringify a JSON scalar (numbers/bools become their JSON form).
fn scalar_string(v: &Value) -> String {
    match v {
        Value::String(s) => s.clone(),
        Value::Number(n) => n.to_string(),
        Value::Bool(b) => b.to_string(),
        _ => String::new(),
    }
}

fn created_string(v: &Value) -> String {
    match v.get("Created").or_else(|| v.get("created")) {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}

pub fn parse_labels(v: &Value) -> HashMap<String, String> {
    let mut out = HashMap::new();
    if let Some(obj) = v.get("Labels").or_else(|| v.get("labels")).and_then(|x| x.as_object()) {
        for (k, val) in obj {
            out.insert(k.clone(), scalar_string(val));
        }
    }
    out
}

/// Container name from libpod payloads: `Name`, string `Names`, or first
/// entry of array `Names` (often with a leading `/`).
fn container_name(v: &Value) -> String {
    if let Some(s) = str_field(v, &["Name", "name", "Names", "names"]) {
        return s.trim_start_matches('/').to_string();
    }
    for key in ["Names", "names"] {
        if let Some(arr) = v.get(key).and_then(|x| x.as_array()) {
            if let Some(first) = arr.first().and_then(|x| x.as_str()) {
                return first.trim_start_matches('/').to_string();
            }
        }
    }
    String::new()
}

fn container_status(v: &Value) -> String {
    str_field(v, &["State", "state", "Status", "status"]).unwrap_or("unknown").to_string()
}

pub fn parse_pod_container(v: &Value) -> PodContainerInfo {
    PodContainerInfo {
        id: str_field(v, &["Id", "ID", "id"]).unwrap_or("").to_string(),
        name: container_name(v),
        status: container_status(v),
    }
}

fn parse_pod(v: &Value, runtime_id: &str, owner: &str) -> PodInfo {
    let containers = v
        .get("Containers")
        .or_else(|| v.get("containers"))
        .and_then(|x| x.as_array())
        .map(|arr| arr.iter().map(parse_pod_container).collect())
        .unwrap_or_default();
    PodInfo {
        id: str_field(v, &["Id", "ID", "id"]).unwrap_or("").to_string(),
        name: str_field(v, &["Name", "name"]).unwrap_or("").trim_start_matches('/').to_string(),
        status: str_field(v, &["Status", "status", "State", "state"]).unwrap_or("unknown").to_string(),
        runtime_id: runtime_id.to_string(),
        owner: owner.to_string(),
        created: created_string(v),
        infra_id: str_field(v, &["InfraId", "InfraID", "infra_id", "infraId"]).unwrap_or("").to_string(),
        ports: extract_ports(v),
        labels: parse_labels(v),
        containers,
    }
}

/// Parse a libpod `GET .../pods/json` body (JSON array) for one runtime.
pub fn parse_pods_json(body: &[u8], runtime_id: &str, owner: &str) -> Vec<PodInfo> {
    let v: Value = match serde_json::from_slice(body) {
        Ok(v) => v,
        Err(_) => return Vec::new(),
    };
    match v.as_array() {
        Some(arr) => arr.iter().map(|p| parse_pod(p, runtime_id, owner)).collect(),
        None => Vec::new(),
    }
}

/// Pod names: letters, digits, `_`, `.`, `-` (the `podman pod create` rules).
pub fn validate_pod_name(name: &str) -> ApiResult<()> {
    let name = name.trim();
    if name.is_empty() || name.len() > 128 || name == "." || name == ".." {
        return Err(ApiErr::bad("invalid pod name"));
    }
    if !name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '.' || c == '-') {
        return Err(ApiErr::bad("pod name may only contain letters, digits, '_', '.' and '-'"));
    }
    Ok(())
}

fn validate_port_spec(p: &str) -> ApiResult<()> {
    let p = p.trim();
    if p.is_empty()
        || !p.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '-' | '.' | '/' | '[' | ']'))
    {
        return Err(ApiErr::bad(&format!("invalid port mapping: {p}")));
    }
    Ok(())
}

fn validate_labels(labels: &HashMap<String, String>) -> ApiResult<()> {
    for k in labels.keys() {
        if k.is_empty()
            || k.contains(|c: char| c.is_whitespace() || c == '=')
            || !k.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-' | '/'))
        {
            return Err(ApiErr::bad(&format!("invalid pod label key: {k}")));
        }
    }
    Ok(())
}

// ---------------- runtime helpers ----------------

async fn resolve_podman_runtime(state: &AppState, runtime_id: &str) -> ApiResult<RuntimeInfo> {
    let rt = cont::resolve_runtime(state, runtime_id).await?;
    if rt.engine != "podman" {
        return Err(ApiErr::bad("pods are only supported on Podman runtimes"));
    }
    Ok(rt)
}

/// Run `podman <args>` for a runtime, hopping to the owning user
/// (`sudo -n -u <owner>` + `XDG_RUNTIME_DIR`) for rootless Podman.
async fn run_podman(rt: &RuntimeInfo, args: &[String]) -> (String, String, bool) {
    let arg_refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
    let owner = rt.owner.as_str();
    let owner_uid = rt.uid.or_else(|| util::uid_for_user(owner));
    let needs_hop = owner != "root" && util::current_uid() != owner_uid.unwrap_or(u32::MAX);
    if needs_hop {
        if let (Some(uid), Some(sudo)) = (owner_uid, util::which("sudo")) {
            let home = util::home_for_user(owner).unwrap_or_else(|| format!("/home/{owner}"));
            let mut c = tokio::process::Command::new(sudo);
            c.arg("-n")
                .arg("-u")
                .arg(owner)
                .env("XDG_RUNTIME_DIR", format!("/run/user/{uid}"))
                .env("HOME", home)
                .arg("podman")
                .args(&arg_refs);
            return util::run_capture(&mut c, 60).await;
        }
    } else if !util::is_root() && owner == "root" && rt.scope == "system" {
        // System (rootful) Podman while we run unprivileged: hop to root.
        if let Some(sudo) = util::which("sudo") {
            let mut c = tokio::process::Command::new(sudo);
            c.arg("-n").env_remove("XDG_RUNTIME_DIR").arg("podman").args(&arg_refs);
            return util::run_capture(&mut c, 60).await;
        }
    }
    let mut c = tokio::process::Command::new("podman");
    c.args(&arg_refs);
    util::run_capture(&mut c, 60).await
}

fn pod_create_args(name: &str, ports: Option<&[String]>, labels: Option<&HashMap<String, String>>) -> Vec<String> {
    let mut args: Vec<String> = vec!["pod".into(), "create".into(), "--name".into(), name.into()];
    if let Some(ports) = ports {
        for p in ports {
            args.push("-p".into());
            args.push(p.clone());
        }
    }
    if let Some(labels) = labels {
        for (k, v) in labels {
            args.push("--label".into());
            args.push(format!("{k}={v}"));
        }
    }
    args
}

// ---------------- list ----------------

/// List pods from every available Podman runtime in parallel. `[]` when there are none.
pub async fn list_pods(state: &AppState) -> Vec<PodInfo> {
    let runtimes = cont::discover_runtimes(state).await;
    let rt_futs = runtimes
        .into_iter()
        .filter(|r| r.available && r.engine == "podman")
        .map(|rt| async move {
            let resp = cont::unix_request(&rt.socket, "GET", "/v4.0.0/libpod/pods/json", None).await;
            let (status, body) = match resp {
                Ok((s, b)) if (200..300).contains(&s) => (s, b),
                Ok((s, _)) if s == 404 => match cont::unix_request(&rt.socket, "GET", "/libpod/pods/json", None).await {
                    Ok(x) => x,
                    Err(_) => return Vec::new(),
                },
                _ => return Vec::new(),
            };
            if !(200..300).contains(&status) {
                return Vec::new();
            }
            let pods = parse_pods_json(&body, &rt.id, &rt.owner);
            // Enrich published ports concurrently when list payload omits them.
            let inspect_futs = pods.into_iter().map(|mut pod| {
                let sock = rt.socket.clone();
                async move {
                    if pod.ports.is_empty() && !pod.name.is_empty() {
                        let enc_name = cont::enc(&pod.name);
                        let path = format!("/v4.0.0/libpod/pods/{enc_name}/json");
                        if let Ok((200..=299, ibody)) = cont::unix_request(&sock, "GET", &path, None).await {
                            if let Ok(summary) = parse_pod_inspect(&String::from_utf8_lossy(&ibody)) {
                                pod.ports = summary.ports;
                            }
                        }
                    }
                    pod
                }
            });
            futures_util::future::join_all(inspect_futs).await
        });
    futures_util::future::join_all(rt_futs).await.into_iter().flatten().collect()
}

// ---------------- create ----------------

/// Create a pod on a Podman runtime; returns combined CLI output.
pub async fn create_pod(
    state: &AppState,
    runtime_id: &str,
    name: &str,
    ports: Option<Vec<String>>,
    labels: Option<HashMap<String, String>>,
) -> ApiResult<String> {
    let name = name.trim();
    validate_pod_name(name)?;
    if let Some(ps) = &ports {
        for p in ps {
            validate_port_spec(p)?;
        }
    }
    if let Some(ls) = &labels {
        validate_labels(ls)?;
    }
    let rt = resolve_podman_runtime(state, runtime_id).await?;
    let args = pod_create_args(name, ports.as_deref(), labels.as_ref());
    let (out, err, ok) = run_podman(&rt, &args).await;
    let combined = format!("{out}{err}").trim().to_string();
    if !ok {
        return Err(ApiErr::internal(format!("pod create failed: {combined}")));
    }
    Ok(combined)
}

// ---------------- inspect / update ----------------

/// Summary of a `podman pod inspect` payload used by the safe-edit flow.
#[derive(Debug, Clone, PartialEq)]
pub struct PodInspectSummary {
    pub infra_id: String,
    pub labels: HashMap<String, String>,
    pub ports: Vec<String>,
    pub containers: Vec<PodContainerInfo>,
}

impl PodInspectSummary {
    /// Non-infra containers belonging to the pod.
    pub fn workload_containers(&self) -> Vec<&PodContainerInfo> {
        self.containers
            .iter()
            .filter(|c| self.infra_id.is_empty() || c.id != self.infra_id)
            .collect()
    }
    pub fn has_workload_containers(&self) -> bool {
        !self.workload_containers().is_empty()
    }
    pub fn has_running_workload(&self) -> bool {
        self.workload_containers().iter().any(|c| {
            matches!(c.status.to_ascii_lowercase().as_str(), "running" | "paused")
        })
    }
}

fn extract_ports(v: &Value) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut push = |s: String| {
        let s = s.trim().to_string();
        if !s.is_empty() && !out.contains(&s) {
            out.push(s);
        }
    };
    for key in ["Ports", "ports"] {
        if let Some(arr) = v.get(key).and_then(|x| x.as_array()) {
            for item in arr {
                match item {
                    Value::String(s) => push(s.clone()),
                    Value::Object(_) => {
                        let host = ["HostPort", "host_port", "hostPort", "PublishedPort", "published"]
                            .iter()
                            .find_map(|k| item.get(*k))
                            .map(scalar_string);
                        let container = ["ContainerPort", "container_port", "containerPort", "PrivatePort", "private"]
                            .iter()
                            .find_map(|k| item.get(*k))
                            .map(scalar_string);
                        let proto = ["Protocol", "protocol", "Type", "type"]
                            .iter()
                            .find_map(|k| item.get(*k).and_then(|x| x.as_str()))
                            .unwrap_or("tcp");
                        match (host, container) {
                            (Some(h), Some(c)) if !h.is_empty() => push(format!("{h}:{c}/{proto}")),
                            (None, Some(c)) if !c.is_empty() => push(format!("{c}/{proto}")),
                            _ => {}
                        }
                    }
                    _ => {}
                }
            }
        }
    }
    // libpod inspect nests port mappings under the pod config.
    for key in ["PortMappings", "port_mappings"] {
        if let Some(arr) = v.get(key).and_then(|x| x.as_array()) {
            for item in arr {
                let host = ["host_port", "HostPort", "hostPort"].iter().find_map(|k| item.get(*k)).map(scalar_string);
                let container = ["container_port", "ContainerPort", "containerPort"]
                    .iter()
                    .find_map(|k| item.get(*k))
                    .map(scalar_string);
                let proto = item.get("protocol").or_else(|| item.get("Protocol")).and_then(|x| x.as_str()).unwrap_or("tcp");
                match (host, container) {
                    (Some(h), Some(c)) if !h.is_empty() => push(format!("{h}:{c}/{proto}")),
                    (None, Some(c)) if !c.is_empty() => push(format!("{c}/{proto}")),
                    _ => {}
                }
            }
        }
    }
    // Podman 6 inspect stores published ports under InfraConfig.PortBindings:
    // { "80/tcp": [ { "HostIp": "0.0.0.0", "HostPort": "18090" } ] }
    let binding_sources = [
        v.get("InfraConfig").and_then(|ic| ic.get("PortBindings")),
        v.get("infra_config").and_then(|ic| ic.get("port_bindings")),
        v.get("PortBindings"),
        v.get("port_bindings"),
    ];
    for src in binding_sources.into_iter().flatten() {
        if let Some(map) = src.as_object() {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            for container_spec in keys {
                if let Some(arr) = map.get(container_spec).and_then(|x| x.as_array()) {
                    for binding in arr {
                        let host_port = ["HostPort", "host_port", "hostPort"]
                            .iter()
                            .find_map(|k| binding.get(*k))
                            .map(scalar_string)
                            .unwrap_or_default();
                        let host_ip = ["HostIp", "HostIP", "host_ip", "hostIp"]
                            .iter()
                            .find_map(|k| binding.get(*k).and_then(|x| x.as_str()))
                            .unwrap_or("")
                            .trim();
                        if !host_port.is_empty() {
                            if !host_ip.is_empty() && host_ip != "0.0.0.0" && host_ip != "::" {
                                push(format!("{host_ip}:{host_port}:{container_spec}"));
                            } else {
                                push(format!("{host_port}:{container_spec}"));
                            }
                        }
                    }
                }
            }
        }
    }
    out
}

/// Parse `podman pod inspect <name>` output (object or single-element array).
pub fn parse_pod_inspect(body: &str) -> ApiResult<PodInspectSummary> {
    let v: Value = serde_json::from_str(body).map_err(|e| ApiErr::internal(format!("invalid pod inspect output: {e}")))?;
    let pod = match &v {
        Value::Array(arr) => arr.first().cloned().unwrap_or(Value::Null),
        other => other.clone(),
    };
    if pod.is_null() {
        return Err(ApiErr::not_found("pod not found"));
    }
    // Labels may live at the top level or under Config.Labels.
    let mut labels = parse_labels(&pod);
    if labels.is_empty() {
        if let Some(cfg) = pod.get("Config").or_else(|| pod.get("config")) {
            labels = parse_labels(cfg);
        }
    }
    let mut ports = extract_ports(&pod);
    if ports.is_empty() {
        if let Some(cfg) = pod.get("Config").or_else(|| pod.get("config")) {
            ports = extract_ports(cfg);
        }
    }
    let containers = pod
        .get("Containers")
        .and_then(|x| x.as_array())
        .map(|arr| arr.iter().map(parse_pod_container).collect())
        .unwrap_or_default();
    Ok(PodInspectSummary {
        infra_id: str_field(&pod, &["InfraContainerID", "InfraId", "InfraID", "infra_id", "infraContainerId"])
            .unwrap_or("")
            .to_string(),
        labels,
        ports,
        containers,
    })
}

async fn inspect_pod(rt: &RuntimeInfo, name: &str) -> ApiResult<PodInspectSummary> {
    let args = vec!["pod".into(), "inspect".into(), name.into()];
    let (out, err, ok) = run_podman(rt, &args).await;
    if !ok {
        let combined = format!("{out}{err}").trim().to_string();
        if combined.to_ascii_lowercase().contains("no such") || combined.to_ascii_lowercase().contains("not found") {
            return Err(ApiErr::not_found("pod not found"));
        }
        return Err(ApiErr::internal(format!("pod inspect failed: {combined}")));
    }
    parse_pod_inspect(&out)
}

/// Safely edit a pod: Podman cannot mutate a pod in place, so the pod is
/// removed and recreated. Refuses (400) while workload containers exist
/// unless `force` is set. Unspecified ports/labels keep their current values.
pub async fn update_pod(
    state: &AppState,
    runtime_id: &str,
    name: &str,
    new_name: Option<String>,
    ports: Option<Vec<String>>,
    labels: Option<HashMap<String, String>>,
    force: bool,
) -> ApiResult<String> {
    let name = name.trim();
    validate_pod_name(name)?;
    let final_name = new_name
        .as_deref()
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .unwrap_or(name)
        .to_string();
    validate_pod_name(&final_name)?;
    if let Some(ps) = &ports {
        for p in ps {
            validate_port_spec(p)?;
        }
    }
    if let Some(ls) = &labels {
        validate_labels(ls)?;
    }

    let rt = resolve_podman_runtime(state, runtime_id).await?;
    let summary = inspect_pod(&rt, name).await?;

    if summary.has_workload_containers() && !force {
        let detail = if summary.has_running_workload() {
            "pod has running containers: stop and remove the containers in the pod first"
        } else {
            "pod has containers: remove the containers in the pod first"
        };
        return Err(ApiErr::bad(&format!(
            "{detail}, or pass force=true to remove the pod together with its containers and recreate it"
        )));
    }

    let final_ports = ports.unwrap_or_else(|| summary.ports.clone());
    let final_labels = labels.unwrap_or_else(|| summary.labels.clone());

    let mut rm_args = vec!["pod".into(), "rm".into()];
    if force {
        rm_args.push("-f".into());
    }
    rm_args.push(name.into());
    let (out, err, ok) = run_podman(&rt, &rm_args).await;
    if !ok {
        return Err(ApiErr::internal(format!("pod remove failed: {}{}", out.trim(), err.trim())));
    }

    let create_args = pod_create_args(&final_name, Some(&final_ports), Some(&final_labels));
    let (out, err, ok) = run_podman(&rt, &create_args).await;
    if !ok {
        // Best effort: recreate the original pod so a failed edit loses nothing.
        let rollback_args = pod_create_args(name, Some(&summary.ports), Some(&summary.labels));
        let _ = run_podman(&rt, &rollback_args).await;
        return Err(ApiErr::internal(format!(
            "pod recreate failed: {}{} (attempted to restore the original pod {name})",
            out.trim(),
            err.trim()
        )));
    }
    Ok(final_name)
}

// ---------------- actions ----------------

pub const POD_ACTIONS: [&str; 6] = ["start", "stop", "restart", "pause", "unpause", "remove"];

/// Start/stop/restart/pause/unpause/remove a pod via the libpod API
/// (`POST /v4.0.0/libpod/pods/{name}/{action}`, falling back to the
/// unversioned path; removal is `DELETE ...?force=true`).
pub async fn pod_action(state: &AppState, runtime_id: &str, name: &str, action: &str) -> ApiResult<()> {
    if !POD_ACTIONS.contains(&action) {
        return Err(ApiErr::bad("unsupported pod action"));
    }
    let rt = resolve_podman_runtime(state, runtime_id).await?;
    let enc_name = cont::enc(name.trim());
    let (method, paths) = if action == "remove" {
        (
            "DELETE",
            vec![
                format!("/v4.0.0/libpod/pods/{enc_name}?force=true"),
                format!("/libpod/pods/{enc_name}?force=true"),
            ],
        )
    } else {
        (
            "POST",
            vec![
                format!("/v4.0.0/libpod/pods/{enc_name}/{action}"),
                format!("/libpod/pods/{enc_name}/{action}"),
            ],
        )
    };
    let mut last_status = 0u16;
    let mut last_body: Vec<u8> = Vec::new();
    for path in &paths {
        let (status, body) = cont::unix_request(&rt.socket, method, path, None)
            .await
            .map_err(|e| ApiErr::internal(e))?;
        last_status = status;
        last_body = body;
        if (200..300).contains(&status) || status == 304 {
            return Ok(());
        }
        if status != 404 {
            break;
        }
    }
    Err(ApiErr::internal(format!(
        "runtime HTTP {last_status}: {}",
        String::from_utf8_lossy(&last_body).trim()
    )))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_pods_json() -> Vec<u8> {
        serde_json::to_vec(&serde_json::json!([
            {
                "Id": "abc123",
                "Name": "web-pod",
                "Status": "Running",
                "Created": "2026-01-02T03:04:05Z",
                "InfraId": "infra111",
                "Ports": ["8080:80/tcp"],
                "Labels": {"app": "web", "tier": "frontend"},
                "Containers": [
                    {"Id": "infra111", "Names": ["/web-pod-infra"], "State": "running"},
                    {"Id": "c222", "Names": ["/web"], "State": "running"},
                    {"Id": "c333", "Name": "sidecar", "Status": "exited"}
                ]
            },
            {
                "id": "def456",
                "name": "db-pod",
                "state": "Created",
                "created": 1735689600,
                "labels": {},
                "containers": []
            }
        ]))
        .unwrap()
    }

    #[test]
    fn parses_pod_list_json() {
        let pods = parse_pods_json(&sample_pods_json(), "podman-user-1000", "alice");
        assert_eq!(pods.len(), 2);
        let p = &pods[0];
        assert_eq!(p.id, "abc123");
        assert_eq!(p.name, "web-pod");
        assert_eq!(p.status, "Running");
        assert_eq!(p.runtime_id, "podman-user-1000");
        assert_eq!(p.owner, "alice");
        assert_eq!(p.created, "2026-01-02T03:04:05Z");
        assert_eq!(p.infra_id, "infra111");
        assert_eq!(p.ports, vec!["8080:80/tcp".to_string()]);
        assert_eq!(p.labels.get("app").map(|s| s.as_str()), Some("web"));
        assert_eq!(p.containers.len(), 3);
        assert_eq!(p.containers[0].name, "web-pod-infra");
        assert_eq!(p.containers[0].status, "running");
        assert_eq!(p.containers[1].name, "web");
        assert_eq!(p.containers[2].name, "sidecar");
        assert_eq!(p.containers[2].status, "exited");
        let p2 = &pods[1];
        assert_eq!(p2.name, "db-pod");
        assert_eq!(p2.status, "Created");
        assert_eq!(p2.created, "1735689600");
        assert!(p2.containers.is_empty());
        // Garbage / empty bodies degrade to no pods instead of an error.
        assert!(parse_pods_json(b"not json", "r", "root").is_empty());
        assert!(parse_pods_json(b"[]", "r", "root").is_empty());
        assert!(parse_pods_json(b"{}", "r", "root").is_empty());
    }

    #[test]
    fn pod_name_validation() {
        assert!(validate_pod_name("web").is_ok());
        assert!(validate_pod_name("web-pod_1.2").is_ok());
        assert!(validate_pod_name("").is_err());
        assert!(validate_pod_name("../etc").is_err());
        assert!(validate_pod_name("a/b").is_err());
        assert!(validate_pod_name("a b").is_err());
        assert!(validate_pod_name("a;rm -rf /").is_err());
        assert!(validate_pod_name("..").is_err());
    }

    #[test]
    fn inspect_summary_and_workload_detection() {
        let body = serde_json::json!({
            "Id": "p1",
            "Name": "web-pod",
            "InfraId": "infra1",
            "Labels": {"app": "web"},
            "Ports": ["8080:80/tcp"],
            "Containers": [
                {"Id": "infra1", "Names": ["/web-pod-infra"], "State": "running"},
                {"Id": "worker1", "Names": ["/worker"], "State": "running"}
            ]
        })
        .to_string();
        let s = parse_pod_inspect(&body).unwrap();
        assert_eq!(s.infra_id, "infra1");
        assert_eq!(s.labels.get("app").map(|x| x.as_str()), Some("web"));
        assert_eq!(s.ports, vec!["8080:80/tcp".to_string()]);
        assert!(s.has_workload_containers());
        assert!(s.has_running_workload());
        assert_eq!(s.workload_containers().len(), 1);
        assert_eq!(s.workload_containers()[0].id, "worker1");

        // Infra-only pod: no workload containers.
        let empty = serde_json::json!({
            "Id": "p2", "Name": "empty", "InfraId": "infra2",
            "Containers": [{"Id": "infra2", "State": "running"}]
        })
        .to_string();
        let s2 = parse_pod_inspect(&empty).unwrap();
        assert!(!s2.has_workload_containers());
        assert!(!s2.has_running_workload());

        // Array-wrapped inspect output (podman wraps some outputs in [...]).
        let wrapped = format!("[{empty}]");
        assert!(parse_pod_inspect(&wrapped).is_ok());

        // Real Podman 6.1.4 inspect payload: InfraContainerID + InfraConfig.PortBindings.
        let podman6 = serde_json::json!([{
            "Id": "965cc23e7b35",
            "Name": "dsd-qa-pod",
            "State": "Created",
            "Labels": {"env": "qa"},
            "InfraContainerID": "a4b3e5d805ed",
            "InfraConfig": {
                "PortBindings": {
                    "80/tcp": [{"HostIp": "0.0.0.0", "HostPort": "18090"}]
                }
            },
            "Containers": [
                {"Id": "a4b3e5d805ed", "Name": "965cc23e7b35-infra", "State": "created"}
            ]
        }])
        .to_string();
        let s6 = parse_pod_inspect(&podman6).unwrap();
        assert_eq!(s6.infra_id, "a4b3e5d805ed");
        assert!(!s6.has_workload_containers());
        assert_eq!(s6.ports, vec!["18090:80/tcp".to_string()]);
    }

    #[test]
    fn create_args_shape() {
        let mut labels = HashMap::new();
        labels.insert("app".to_string(), "web".to_string());
        let args = pod_create_args("web-pod", Some(&["8080:80".to_string()]), Some(&labels));
        assert_eq!(args, vec!["pod", "create", "--name", "web-pod", "-p", "8080:80", "--label", "app=web"]);
        let bare = pod_create_args("bare", None, None);
        assert_eq!(bare, vec!["pod", "create", "--name", "bare"]);
    }
}
