use serde::{Deserialize, Serialize};

pub fn now_rfc3339() -> String {
    chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string()
}
pub fn now_ts() -> i64 { chrono::Utc::now().timestamp() }

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct UserInfo {
    pub id: i64,
    pub username: String,
    pub role: String, // admin | operator | viewer
    pub created_at: String,
}
impl UserInfo {
    pub fn rank(&self) -> u8 {
        match self.role.as_str() { "admin" => 3, "operator" => 2, _ => 1 }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskInfo {
    pub name: String,
    pub mount: String,
    pub fs: String,
    pub used_bytes: u64,
    pub total_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NetworkInfo {
    pub name: String,
    pub rx_bytes_sec: u64,
    pub tx_bytes_sec: u64,
    pub rx_total: u64,
    pub tx_total: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TempInfo {
    pub label: String,
    pub celsius: f32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SystemSnapshot {
    pub timestamp: i64,
    pub hostname: String,
    #[serde(default)]
    pub os_id: String,
    pub os: String,
    pub kernel: String,
    pub uptime_secs: u64,
    pub cpu_usage_pct: f32,
    pub cpu_cores: Vec<f32>,
    pub load_avg: [f64; 3],
    pub mem_used_bytes: u64,
    pub mem_total_bytes: u64,
    pub swap_used_bytes: u64,
    pub swap_total_bytes: u64,
    pub disks: Vec<DiskInfo>,
    pub networks: Vec<NetworkInfo>,
    pub temps: Vec<TempInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HistoryPoint {
    pub timestamp: i64,
    pub cpu_pct: f32,
    pub mem_pct: f32,
    pub net_rx: u64,
    pub net_tx: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuntimeInfo {
    pub id: String,
    pub engine: String, // docker | podman
    pub scope: String,  // system | rootless
    pub owner: String,
    pub uid: Option<u32>,
    pub socket: String,
    pub available: bool,
    pub version: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ContainerInfo {
    pub id: String,
    pub name: String,
    pub image: String,
    pub state: String,
    pub status: String,
    pub engine: String,
    pub runtime_id: String,
    pub owner: String,
    pub stack: Option<String>,
    pub ports: Vec<String>,
    pub created: i64,
    pub update_available: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StackInfo {
    pub name: String,
    pub path: String,
    pub engine: String,
    pub owner: String,
    pub status: String, // running | partial | stopped
    pub compose_yaml: String,
    pub services_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PortMapping {
    pub host: u16,
    pub container: u16,
    #[serde(default = "default_tcp")]
    pub proto: String,
}
fn default_tcp() -> String { "tcp".into() }

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VolumeMapping {
    pub host: String,
    pub container: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EnvVar {
    pub key: String,
    pub value: String,
    #[serde(default)]
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CatalogApp {
    pub id: String,
    pub name: String,
    pub tagline: String,
    pub category: String,
    pub image: String,
    pub tag: String,
    pub icon: String,
    pub ports: Vec<PortMapping>,
    pub volumes: Vec<VolumeMapping>,
    pub env: Vec<EnvVar>,
    pub recommended_engine: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpdateInfo {
    pub runtime_id: String,
    pub container_id: String,
    pub name: String,
    pub image: String,
    pub engine: String,
    pub local_digest: Option<String>,
    pub remote_digest: Option<String>,
    pub update_available: bool,
    pub checked_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HostPackages {
    pub manager: Option<String>,
    pub pending_count: u32,
    pub checked_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TsPeer {
    pub id: String,
    pub hostname: String,
    pub dns_name: String,
    pub ips: Vec<String>,
    pub os: String,
    pub online: bool,
    pub direct: bool,
    pub relay: Option<String>,
    pub last_seen: Option<String>,
    pub exit_node: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TsSelf {
    pub hostname: String,
    pub dns_name: String,
    pub ips: Vec<String>,
    pub os: String,
    pub online: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TailscaleStatus {
    pub installed: bool,
    pub daemon_running: bool,
    pub backend_state: String,
    pub self_node: Option<TsSelf>,
    pub auth_url: Option<String>,
    pub serve_enabled: bool,
    pub serve_url: Option<String>,
    pub peers: Vec<TsPeer>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HostUser {
    pub username: String,
    pub uid: u32,
    pub gid: u32,
    pub home: String,
    pub shell: String,
    pub groups: Vec<String>,
    pub linger: bool,
    pub has_podman_socket: bool,
    pub ssh_keys_count: usize,
    #[serde(default)]
    pub is_sudoer: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Bookmark {
    pub id: i64,
    pub name: String,
    pub url: String,
    pub category: String,
    pub icon: String,
    pub check_enabled: bool,
    pub status: String, // up | down | unknown
    pub latency_ms: Option<u32>,
    pub uptime_24h: Option<f32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SystemdUnit {
    pub name: String,
    pub load: String,
    pub active: String,
    pub sub: String,
    pub description: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AlertRule {
    pub id: i64,
    pub name: String,
    pub metric: String,
    pub operator: String,
    pub threshold: f64,
    pub duration_secs: i64,
    pub severity: String,
    pub enabled: bool,
    pub webhook_id: Option<i64>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AlertEvent {
    pub id: i64,
    pub rule_id: Option<i64>,
    pub name: String,
    pub message: String,
    pub value: Option<f64>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WebhookConfig {
    pub id: i64,
    pub name: String,
    pub url: String,
    pub kind: String,
    pub enabled: bool,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuditEntry {
    pub id: i64,
    pub username: String,
    pub action: String,
    pub target: String,
    pub created_at: String,
}
