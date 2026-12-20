use crate::models::*;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use sysinfo::{Components, Disks, Networks, System};

pub struct Sampler {
    sys: System,
    networks: Networks,
    disks: Disks,
    components: Components,
    prev_net: HashMap<String, (u64, u64)>,
    next_net: HashMap<String, (u64, u64)>,
    prev_at: std::time::Instant,
    cpu_primed: bool,
    os_name: String,
    kernel: String,
    os_id: String,
}

impl Sampler {
    pub fn new() -> Self {
        let os_name = {
            let name = System::name().unwrap_or_else(|| "Linux".into());
            match System::long_os_version() {
                Some(v) if !v.is_empty() && v != name => {
                    let v = v.strip_prefix(&format!("{name} ")).unwrap_or(&v).to_string();
                    if v == name || v.is_empty() { name } else { format!("{name} {v}").replace(" Linux ", " ") }
                }
                _ => name,
            }
        };
        Self {
            sys: System::new(),
            networks: Networks::new_with_refreshed_list(),
            disks: Disks::new_with_refreshed_list(),
            components: Components::new_with_refreshed_list(),
            prev_net: HashMap::new(),
            next_net: HashMap::new(),
            prev_at: std::time::Instant::now(),
            cpu_primed: false,
            os_name,
            kernel: System::kernel_version().unwrap_or_default(),
            os_id: os_release_id(),
        }
    }

    pub fn collect(&mut self) -> SystemSnapshot {
        // Two-phase CPU refresh so per-core/total values are meaningful.
        self.sys.refresh_cpu_usage();
        if !self.cpu_primed {
            std::thread::sleep(std::time::Duration::from_millis(10));
            self.sys.refresh_cpu_usage();
            self.cpu_primed = true;
        }
        self.sys.refresh_memory();
        self.networks.refresh(true);
        self.disks.refresh(true);
        self.components.refresh(true);

        let now = std::time::Instant::now();
        let elapsed = now.duration_since(self.prev_at).as_secs_f64().max(0.2);

        let mut networks = Vec::with_capacity(self.networks.iter().size_hint().0);
        self.next_net.clear();
        for (name, data) in self.networks.iter() {
            let rx = data.received();
            let tx = data.transmitted();
            self.next_net.insert(name.clone(), (rx, tx));
            let (prx, ptx) = self.prev_net.get(name).copied().unwrap_or((rx, tx));
            let rx_rate = (rx.saturating_sub(prx) as f64 / elapsed) as u64;
            let tx_rate = (tx.saturating_sub(ptx) as f64 / elapsed) as u64;
            if name != "lo" || rx > 0 {
                networks.push(NetworkInfo { name: name.clone(), rx_bytes_sec: rx_rate, tx_bytes_sec: tx_rate, rx_total: rx, tx_total: tx });
            }
        }
        std::mem::swap(&mut self.prev_net, &mut self.next_net);
        self.prev_at = now;

        let mut disks: Vec<DiskInfo> = Vec::new();
        for d in self.disks.iter() {
            let total = d.total_space();
            let avail = d.available_space();
            if total == 0 { continue; }
            let mount = d.mount_point().to_string_lossy();
            // De-duplicate by mount point (bind mounts etc.) without HashSet cloning.
            if disks.iter().any(|existing| existing.mount == mount.as_ref()) {
                continue;
            }
            disks.push(DiskInfo {
                name: d.name().to_string_lossy().into_owned(),
                mount: mount.into_owned(),
                fs: d.file_system().to_string_lossy().into_owned(),
                used_bytes: total.saturating_sub(avail),
                total_bytes: total,
            });
        }

        let mut temps = Vec::new();
        for c in self.components.iter() {
            if let Some(t) = c.temperature() {
                temps.push(TempInfo { label: c.label().to_string(), celsius: t });
            }
        }
        temps.sort_by(|a, b| a.label.cmp(&b.label));
        temps.truncate(32);

        let load = System::load_average();

        SystemSnapshot {
            timestamp: now_ts(),
            hostname: System::host_name().unwrap_or_else(|| "server".into()),
            os_id: self.os_id.clone(),
            os: self.os_name.clone(),
            kernel: self.kernel.clone(),
            uptime_secs: System::uptime(),
            cpu_usage_pct: self.sys.global_cpu_usage(),
            cpu_cores: self.sys.cpus().iter().map(|c| c.cpu_usage()).collect(),
            load_avg: [load.one, load.five, load.fifteen],
            mem_used_bytes: self.sys.used_memory(),
            mem_total_bytes: self.sys.total_memory(),
            swap_used_bytes: self.sys.used_swap(),
            swap_total_bytes: self.sys.total_swap(),
            disks,
            networks,
            temps,
        }
    }
}

pub fn mem_pct(snap: &SystemSnapshot) -> f32 {
    if snap.mem_total_bytes == 0 { 0.0 } else { snap.mem_used_bytes as f32 * 100.0 / snap.mem_total_bytes as f32 }
}
pub fn total_rx(snap: &SystemSnapshot) -> u64 { snap.networks.iter().map(|n| n.rx_bytes_sec).sum() }
pub fn total_tx(snap: &SystemSnapshot) -> u64 { snap.networks.iter().map(|n| n.tx_bytes_sec).sum() }

/// Background sampler: collect -> store history -> broadcast -> evaluate alerts.
pub async fn run_sampler(state: crate::state::AppState) {
    let mut ticker = tokio::time::interval(std::time::Duration::from_secs(2));
    ticker.tick().await;
    loop {
        ticker.tick().await;
        let snap = {
            let mut s = state.sampler.lock().unwrap();
            s.collect()
        };
        {
            let mut cur = state.current.lock().unwrap();
            *cur = Some(snap.clone());
        }
        state.db.insert_metric(snap.timestamp, snap.cpu_usage_pct, mem_pct(&snap), total_rx(&snap), total_tx(&snap));

        #[derive(Serialize)]
        struct Envelope<'a, T> {
            r#type: &'static str,
            data: &'a T,
        }
        if let Ok(envelope) = serde_json::to_string(&Envelope { r#type: "metrics", data: &snap }) {
            let _ = state.telemetry.send(envelope);
        }

        // Alert evaluation (throttled per rule via event-count heuristic + 60s DB age check by count)
        for rule in state.db.list_rules().into_iter().filter(|r| r.enabled) {
            let value: f64 = match rule.metric.as_str() {
                "cpu_pct" | "cpu" | "cpu_usage_pct" => snap.cpu_usage_pct as f64,
                "mem_pct" | "memory_pct" | "mem" => mem_pct(&snap) as f64,
                "disk_pct" | "disk" => snap.disks.iter()
                    .filter(|d| d.total_bytes > 0)
                    .map(|d| d.used_bytes as f64 * 100.0 / d.total_bytes as f64)
                    .fold(0.0f64, f64::max),
                "swap_pct" | "swap" => if snap.swap_total_bytes > 0 {
                    snap.swap_used_bytes as f64 * 100.0 / snap.swap_total_bytes as f64
                } else { 0.0 },
                "temp_max" | "temp" => snap.temps.iter().map(|t| t.celsius as f64).fold(0.0f64, f64::max),
                "net_rx" => total_rx(&snap) as f64,
                "net_tx" => total_tx(&snap) as f64,
                "load1" | "load_1" | "load_avg" => snap.load_avg[0],
                "load5" | "load_5" => snap.load_avg[1],
                "load15" | "load_15" => snap.load_avg[2],
                _ => continue,
            };
            let fired = match rule.operator.as_str() {
                ">=" | "gte" => value >= rule.threshold,
                ">" | "gt" => value > rule.threshold,
                "<=" | "lte" => value <= rule.threshold,
                "<" | "lt" => value < rule.threshold,
                "==" | "=" | "eq" => (value - rule.threshold).abs() < f64::EPSILON,
                "!=" | "ne" => (value - rule.threshold).abs() >= f64::EPSILON,
                _ => value >= rule.threshold,
            };
            if fired {
                // Throttle: skip if an event for this rule exists in the last minute.
                let recent = state.db.list_events(50).iter().any(|e| {
                    e.rule_id == Some(rule.id) && within_last_minute(&e.created_at)
                });
                if !recent {
                    let msg = format!("Alert '{}' fired: {} {} {} (current {})", rule.name, rule.metric, rule.operator, rule.threshold, value);
                    let ev = state.db.create_event(Some(rule.id), &rule.name, &msg, Some(value));
                    #[derive(Serialize)]
                    struct AlertEnvelope<'a> {
                        r#type: &'static str,
                        data: &'a AlertEvent,
                    }
                    if let Ok(j) = serde_json::to_string(&AlertEnvelope { r#type: "alert", data: &ev }) {
                        let _ = state.telemetry.send(j.clone());
                        dispatch_webhooks(&state, rule.webhook_id, &j).await;
                    }
                }
            }
        }
    }
}

fn within_last_minute(created_at: &str) -> bool {
    // created_at is RFC3339 seconds; parse roughly by comparing to now string length tolerant parse.
    if let Ok(t) = chrono::DateTime::parse_from_rfc3339(created_at) {
        return (chrono::Utc::now().timestamp() - t.timestamp()).abs() < 60;
    }
    false
}

pub async fn dispatch_webhooks(state: &crate::state::AppState, only_id: Option<i64>, payload: &str) {
    let hooks: Vec<_> = state.db.list_webhooks().into_iter()
        .filter(|w| w.enabled)
        .filter(|w| only_id.map(|id| w.id == id).unwrap_or(true))
        .collect();
    for h in hooks {
        let url = h.url.clone();
        let body = payload.to_string();
        let client = state.http.clone();
        tokio::spawn(async move {
            let _ = client.post(&url).header("content-type", "application/json").body(body).send().await;
        });
    }
}

// ---------------- Hardware specs ----------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HardwareDisk {
    pub name: String,
    pub model: String,
    pub size_bytes: u64,
    pub kind: String, // "SSD" | "HDD" | "NVMe" | "Disk"
    pub transport: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HardwareNic {
    pub name: String,
    pub mac: String,
    pub speed_mbps: Option<u64>,
    pub state: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HardwareSpecs {
    pub cpu_model: String,
    pub cpu_arch: String,
    pub physical_cores: usize,
    pub logical_cores: usize,
    pub cpu_mhz: u64,
    pub memory_total_bytes: u64,
    pub swap_total_bytes: u64,
    pub memory_type: Option<String>,
    pub memory_speed_mts: Option<u32>,
    pub board_vendor: Option<String>,
    pub board_name: Option<String>,
    pub bios_version: Option<String>,
    pub gpus: Vec<String>,
    pub disks: Vec<HardwareDisk>,
    pub nics: Vec<HardwareNic>,
    pub os_name: String,
    pub kernel: String,
}

/// Trim a DMI string and filter factory junk values.
pub fn clean_dmi_value(raw: &str) -> Option<String> {
    let v = raw.trim();
    if v.is_empty() {
        return None;
    }
    let lower = v.to_ascii_lowercase();
    const JUNK: [&str; 3] = [
        "to be filled by o.e.m.",
        "default string",
        "system product name",
    ];
    if JUNK.iter().any(|j| lower == *j) {
        return None;
    }
    Some(v.to_string())
}

fn parse_u64_loose(v: Option<&serde_json::Value>) -> u64 {
    match v {
        Some(serde_json::Value::Number(n)) => n.as_u64().unwrap_or_else(|| n.as_f64().map(|f| f as u64).unwrap_or(0)),
        Some(serde_json::Value::String(s)) => {
            let cleaned: String = s.chars().filter(|c| c.is_ascii_digit()).collect();
            cleaned.parse::<u64>().unwrap_or(0)
        }
        _ => 0,
    }
}

fn parse_bool_loose(v: Option<&serde_json::Value>) -> Option<bool> {
    match v {
        Some(serde_json::Value::Bool(b)) => Some(*b),
        Some(serde_json::Value::String(s)) => match s.trim() {
            "true" | "1" => Some(true),
            "false" | "0" => Some(false),
            _ => None,
        },
        Some(serde_json::Value::Number(n)) => n.as_i64().map(|i| i != 0),
        _ => None,
    }
}

fn disk_kind(tran: &str, rota: Option<bool>) -> String {
    if tran.eq_ignore_ascii_case("nvme") {
        "NVMe".into()
    } else if rota == Some(false) {
        "SSD".into()
    } else if rota == Some(true) {
        "HDD".into()
    } else {
        "Disk".into()
    }
}

/// Parse `lsblk -J -d -b -o NAME,MODEL,SIZE,ROTA,TRAN,TYPE` JSON output.
pub fn parse_lsblk_json(text: &str) -> Vec<HardwareDisk> {
    let Ok(v) = serde_json::from_str::<serde_json::Value>(text) else {
        return Vec::new();
    };
    let Some(arr) = v.get("blockdevices").and_then(|x| x.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    fn walk(arr: &[serde_json::Value], out: &mut Vec<HardwareDisk>) {
        for d in arr {
            let ty = d.get("type").and_then(|x| x.as_str()).unwrap_or("");
            if ty.eq_ignore_ascii_case("disk") {
                let name = d.get("name").and_then(|x| x.as_str()).unwrap_or("").to_string();
                if name.starts_with("zram") || name.starts_with("loop") || name.starts_with("ram") {
                    continue;
                }
                let model = d
                    .get("model")
                    .and_then(|x| x.as_str())
                    .map(|s| s.trim().to_string())
                    .unwrap_or_default();
                let tran = d.get("tran").and_then(|x| x.as_str()).unwrap_or("").trim().to_string();
                let rota = parse_bool_loose(d.get("rota"));
                let kind = disk_kind(&tran, rota);
                out.push(HardwareDisk {
                    name,
                    model,
                    size_bytes: parse_u64_loose(d.get("size")),
                    kind,
                    transport: tran,
                });
            }
            if let Some(children) = d.get("children").and_then(|x| x.as_array()) {
                walk(children, out);
            }
        }
    }
    walk(arr, &mut out);
    out
}

/// Parse `dmidecode -t memory` output into (memory type, speed MT/s).
/// Ignores `Unknown` / `Configured` values and `Configured Speed:` lines.
pub fn parse_dmidecode_memory(text: &str) -> (Option<String>, Option<u32>) {
    let mut mem_type: Option<String> = None;
    let mut speed: Option<u32> = None;
    for raw in text.lines() {
        let line = raw.trim();
        if mem_type.is_none() {
            if let Some(v) = line.strip_prefix("Type:") {
                let v = v.trim();
                // "Type Detail:" does not match "Type:" prefix, so this is safe.
                let upper = v.to_ascii_uppercase();
                if !v.is_empty()
                    && !upper.starts_with("UNKNOWN")
                    && (upper.starts_with("DDR") || upper.contains("SDRAM"))
                {
                    // Normalise to the token as printed (e.g. DDR4, LPDDR5).
                    mem_type = Some(v.split_whitespace().next().unwrap_or(v).to_string());
                }
            }
        }
        if speed.is_none() {
            // Exact "Speed:" only — "Configured Speed:" must not match.
            if let Some(v) = line.strip_prefix("Speed:") {
                let v = v.trim();
                if !v.to_ascii_uppercase().starts_with("UNKNOWN") {
                    let digits: String = v.chars().take_while(|c| c.is_ascii_digit()).collect();
                    if let Ok(n) = digits.parse::<u32>() {
                        if n > 0 {
                            speed = Some(n);
                        }
                    }
                }
            }
        }
        if mem_type.is_some() && speed.is_some() {
            break;
        }
    }
    (mem_type, speed)
}

/// Extract GPU descriptions from `lspci` output.
pub fn parse_lspci_output(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for line in text.lines() {
        if line.contains("VGA compatible controller")
            || line.contains("3D controller")
            || line.contains("Display controller")
        {
            let desc = match line.splitn(2, ": ").nth(1) {
                // `00:02.0 VGA ...: Intel ...` — take text after the slot's colon
                // by splitting on the controller label colon if present.
                _ => {
                    if let Some(idx) = line.rfind(": ") {
                        line[idx + 2..].trim().to_string()
                    } else if let Some(idx) = line.find(": ") {
                        line[idx + 2..].trim().to_string()
                    } else {
                        line.trim().to_string()
                    }
                }
            };
            if !desc.is_empty() {
                out.push(desc);
            }
        }
    }
    out
}

/// Parse `/proc/cpuinfo` into (model name, MHz).
pub fn parse_cpuinfo(text: &str) -> (Option<String>, u64) {
    let mut model: Option<String> = None;
    let mut mhz: u64 = 0;
    for line in text.lines() {
        if model.is_none() {
            if let Some((k, v)) = line.split_once(':') {
                if k.trim().eq_ignore_ascii_case("model name") {
                    let v = v.trim();
                    if !v.is_empty() {
                        model = Some(v.to_string());
                    }
                }
            }
        }
        if mhz == 0 {
            if let Some((k, v)) = line.split_once(':') {
                if k.trim().eq_ignore_ascii_case("cpu mhz") {
                    if let Ok(f) = v.trim().parse::<f64>() {
                        mhz = f as u64;
                    }
                }
            }
        }
        if model.is_some() && mhz > 0 {
            break;
        }
    }
    (model, mhz)
}

pub fn gpu_name_from_pci_ids(vendor: &str, device: &str) -> String {
    let vendor_clean = vendor.trim().trim_start_matches("0x");
    let device_clean = device.trim().trim_start_matches("0x");
    let name = match vendor_clean.to_ascii_lowercase().as_str() {
        "8086" => "Intel Graphics",
        "1002" => "AMD Graphics",
        "10de" => "NVIDIA Graphics",
        _ => "Graphics",
    };
    if device_clean.is_empty() {
        name.to_string()
    } else {
        format!("{name} ({vendor_clean}:{device_clean})")
    }
}

fn read_trim(path: &str) -> Option<String> {
    std::fs::read_to_string(path).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

fn dmi_clean(filename: &str) -> Option<String> {
    let raw = std::fs::read_to_string(format!("/sys/class/dmi/id/{filename}")).ok()?;
    clean_dmi_value(&raw)
}

fn scan_gpus_sysfs() -> Vec<String> {
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir("/sys/bus/pci/devices") else {
        return out;
    };
    let mut paths: Vec<_> = entries.flatten().map(|e| e.path()).collect();
    paths.sort();
    for p in paths {
        let class_ok = read_trim(&p.join("class").to_string_lossy())
            .map(|c| {
                let c = c.trim_start_matches("0x");
                c.starts_with("03")
            })
            .unwrap_or(false);
        if !class_ok {
            continue;
        }
        let vendor = read_trim(&p.join("vendor").to_string_lossy()).unwrap_or_default();
        let device = read_trim(&p.join("device").to_string_lossy()).unwrap_or_default();
        out.push(gpu_name_from_pci_ids(&vendor, &device));
    }
    out
}

fn scan_disks_sysfs() -> VecHardwareDiskAlias {
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir("/sys/block") else {
        return out;
    };
    let mut names: Vec<String> = entries.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    for name in names {
        if name.starts_with("loop") || name.starts_with("ram") {
            continue;
        }
        let base = format!("/sys/block/{name}");
        let sectors: u64 = read_trim(&format!("{base}/size")).and_then(|s| s.parse().ok()).unwrap_or(0);
        let size_bytes = sectors.saturating_mul(512);
        let model = read_trim(&format!("{base}/device/model"))
            .or_else(|| read_trim(&format!("{base}/device/name")))
            .unwrap_or_default();
        let tran = read_trim(&format!("{base}/device/transport"))
            .or_else(|| read_trim(&format!("{base}/device/type")))
            .unwrap_or_default();
        let rota = read_trim(&format!("{base}/queue/rotational")).and_then(|s| s.parse::<i64>().ok()).map(|i| i != 0);
        let kind = if name.starts_with("nvme") {
            "NVMe".into()
        } else {
            disk_kind(&tran, rota)
        };
        out.push(HardwareDisk { name, model, size_bytes, kind, transport: tran });
    }
    out
}

// Alias kept private to make the sysfs fallback signature explicit.
type VecHardwareDiskAlias = Vec<HardwareDisk>;

fn scan_nics() -> Vec<HardwareNic> {
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir("/sys/class/net") else {
        return out;
    };
    let mut names: Vec<String> = entries.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    for name in names {
        if name == "lo"
            || name.starts_with("veth")
            || name.starts_with("docker")
            || name.starts_with("podman")
            || name.starts_with("cni")
            || name.starts_with("br-")
        {
            continue;
        }
        let base = format!("/sys/class/net/{name}");
        let mac = read_trim(&format!("{base}/address")).unwrap_or_default();
        let state = read_trim(&format!("{base}/operstate")).unwrap_or_else(|| "unknown".into());
        let speed_mbps = read_trim(&format!("{base}/speed"))
            .and_then(|s| s.parse::<i64>().ok())
            .filter(|&v| v > 0)
            .map(|v| v as u64);
        out.push(HardwareNic { name, mac, speed_mbps, state });
    }
    out
}

/// Collect real hardware specs from sysinfo + sysfs + (optional) system tools.
/// Gracefully degrades when tools such as `lspci`/`dmidecode` are absent.
pub async fn collect_hardware_specs() -> HardwareSpecs {
    // CPU + memory via sysinfo
    let mut sys = System::new();
    sys.refresh_cpu_all();
    sys.refresh_memory();
    let logical_cores = sys.cpus().len();
    let physical_cores = sys.physical_core_count().unwrap_or(logical_cores);
    let cpuinfo_text = std::fs::read_to_string("/proc/cpuinfo").unwrap_or_default();
    let (cpuinfo_model, cpuinfo_mhz) = parse_cpuinfo(&cpuinfo_text);
    let cpu_model = cpuinfo_model
        .or_else(|| sys.cpus().first().map(|c| c.brand().trim().to_string()).filter(|s| !s.is_empty()))
        .unwrap_or_else(|| "Unknown CPU".into());
    let cpu_mhz = if cpuinfo_mhz > 0 {
        cpuinfo_mhz
    } else {
        sys.cpus().first().map(|c| c.frequency()).unwrap_or(0)
    };
    let memory_total_bytes = sys.total_memory();
    let swap_total_bytes = sys.total_swap();

    // Memory type/speed via dmidecode (root + installed only)
    let (mut memory_type, mut memory_speed_mts) = (None, None);
    if crate::util::is_root() && crate::util::which("dmidecode").is_some() {
        let mut cmd = tokio::process::Command::new("dmidecode");
        cmd.args(["-t", "memory"]);
        let (out, _err, _ok) = crate::util::run_capture(&mut cmd, 15).await;
        let parsed = parse_dmidecode_memory(&out);
        memory_type = parsed.0;
        memory_speed_mts = parsed.1;
    }

    // Board / BIOS via DMI sysfs (prefer sys_vendor/product_name)
    let board_vendor = dmi_clean("sys_vendor").or_else(|| dmi_clean("board_vendor"));
    let board_name = dmi_clean("product_name").or_else(|| dmi_clean("board_name"));
    let bios_version = dmi_clean("bios_version");

    // GPUs
    let mut gpus: Vec<String> = Vec::new();
    if crate::util::which("lspci").is_some() {
        let mut cmd = tokio::process::Command::new("lspci");
        let (out, _err, _ok) = crate::util::run_capture(&mut cmd, 15).await;
        gpus = parse_lspci_output(&out);
    }
    if gpus.is_empty() {
        gpus = scan_gpus_sysfs();
    }

    // Disks via lsblk
    let mut disks: Vec<HardwareDisk> = Vec::new();
    if crate::util::which("lsblk").is_some() {
        let mut cmd = tokio::process::Command::new("lsblk");
        cmd.env("LC_ALL", "C").args(["-J", "-d", "-b", "-o", "NAME,MODEL,SIZE,ROTA,TRAN,TYPE"]);
        let (out, _err, ok) = crate::util::run_capture(&mut cmd, 15).await;
        if ok || !out.trim().is_empty() {
            disks = parse_lsblk_json(&out);
        }
    }
    if disks.is_empty() {
        disks = scan_disks_sysfs();
    }

    let nics = scan_nics();

    let os_name = {
        let name = System::name().unwrap_or_else(|| "Linux".into());
        match System::long_os_version() {
            Some(v) if !v.is_empty() && v != name => {
                let v = v.strip_prefix(&format!("{name} ")).unwrap_or(&v).to_string();
                if v == name || v.is_empty() { name } else { format!("{name} {v}").replace(" Linux ", " ") }
            }
            _ => name,
        }
    };
    let kernel_ver = System::kernel_version().unwrap_or_default();
    let kernel_name = std::fs::read_to_string("/proc/sys/kernel/ostype")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            match std::env::consts::OS {
                "linux" => "Linux".to_string(),
                "macos" => "Darwin".to_string(),
                "freebsd" => "FreeBSD".to_string(),
                other => other.to_string(),
            }
        });
    let kernel = if kernel_ver.is_empty() {
        kernel_name
    } else if kernel_ver.to_lowercase().starts_with(&kernel_name.to_lowercase()) {
        kernel_ver
    } else {
        format!("{kernel_name} {kernel_ver}")
    };

    HardwareSpecs {
        cpu_model,
        cpu_arch: std::env::consts::ARCH.to_string(),
        physical_cores,
        logical_cores,
        cpu_mhz,
        memory_total_bytes,
        swap_total_bytes,
        memory_type: memory_type.take(),
        memory_speed_mts: memory_speed_mts.take(),
        board_vendor,
        board_name,
        bios_version,
        gpus,
        disks,
        nics,
        os_name,
        kernel,
    }
}

#[cfg(test)]
mod hardware_tests {
    use super::*;

    #[test]
    fn clean_dmi_filters_junk() {
        assert_eq!(clean_dmi_value("  Intel  "), Some("Intel".into()));
        assert_eq!(clean_dmi_value(""), None);
        assert_eq!(clean_dmi_value("   "), None);
        assert_eq!(clean_dmi_value("To Be Filled By O.E.M."), None);
        assert_eq!(clean_dmi_value("Default string"), None);
        assert_eq!(clean_dmi_value("System Product Name"), None);
        assert_eq!(clean_dmi_value("to be filled by o.e.m."), None);
        assert_eq!(clean_dmi_value("NUC8i5BEH"), Some("NUC8i5BEH".into()));
    }

    #[test]
    fn parses_lsblk_samsung_ssd_fixture() {
        let sample = r#"{"blockdevices":[{"name":"sda","model":"Samsung SSD 840 EVO","size":250059350016,"rota":false,"tran":"sata","type":"disk"},{"name":"sdb","model":"WDC WD10EZEX","size":1000204886016,"rota":true,"tran":"sata","type":"disk"},{"name":"nvme0n1","model":"Samsung SSD 970 EVO Plus","size":500107862016,"rota":false,"tran":"nvme","type":"disk"},{"name":"loop0","model":"","size":0,"rota":false,"tran":null,"type":"loop"}]}"#;
        let disks = parse_lsblk_json(sample);
        assert_eq!(disks.len(), 3);
        let ssd = &disks[0];
        assert_eq!(ssd.name, "sda");
        assert_eq!(ssd.model, "Samsung SSD 840 EVO");
        assert_eq!(ssd.size_bytes, 250059350016);
        assert_eq!(ssd.kind, "SSD");
        assert_eq!(ssd.transport, "sata");
        assert_eq!(disks[1].kind, "HDD");
        assert_eq!(disks[2].kind, "NVMe");
        assert_eq!(disks[2].transport, "nvme");
        assert!(disks.iter().all(|d| d.name != "loop0"));
    }

    #[test]
    fn parses_lsblk_string_numbers_and_rota() {
        let sample = r#"{"blockdevices":[{"name":"sda","model":null,"size":"120034123776","rota":"0","tran":"ata","type":"disk"}]}"#;
        let disks = parse_lsblk_json(sample);
        assert_eq!(disks.len(), 1);
        assert_eq!(disks[0].size_bytes, 120034123776);
        assert_eq!(disks[0].kind, "SSD");
        assert_eq!(parse_lsblk_json("not json").len(), 0);
        assert_eq!(parse_lsblk_json("{}").len(), 0);
    }

    #[test]
    fn parses_dmidecode_memory_output() {
        let sample = "\
Handle 0x0011, DMI type 17, 84 bytes\nMemory Device\n\tSize: 16 GB\n\tForm Factor: SODIMM\n\tType: DDR4\n\tType Detail: Synchronous\n\tSpeed: 3200 MT/s\n\tConfigured Speed: 3200 MT/s\n";
        let (ty, speed) = parse_dmidecode_memory(sample);
        assert_eq!(ty.as_deref(), Some("DDR4"));
        assert_eq!(speed, Some(3200));
        // Unknown values are ignored.
        let unknown = "Memory Device\n\tType: Unknown\n\tSpeed: Unknown\n\tType: DDR3\n\tSpeed: 1600 MT/s\n";
        let (ty2, speed2) = parse_dmidecode_memory(unknown);
        assert_eq!(ty2.as_deref(), Some("DDR3"));
        assert_eq!(speed2, Some(1600));
        // Configured-only speed must not be read as Speed.
        let configured_only = "\tType: DDR5\n\tConfigured Speed: 4800 MT/s\n";
        let (ty3, speed3) = parse_dmidecode_memory(configured_only);
        assert_eq!(ty3.as_deref(), Some("DDR5"));
        assert_eq!(speed3, None);
        let (none_ty, none_speed) = parse_dmidecode_memory("");
        assert_eq!(none_ty, None);
        assert_eq!(none_speed, None);
    }

    #[test]
    fn parses_cpuinfo_and_lspci_and_pci_ids() {
        let cpuinfo = "model name\t: Intel(R) Core(TM) i5-8259U CPU @ 2.30GHz\ncpu MHz\t\t: 2304.000\n";
        let (model, mhz) = parse_cpuinfo(cpuinfo);
        assert_eq!(model.as_deref(), Some("Intel(R) Core(TM) i5-8259U CPU @ 2.30GHz"));
        assert_eq!(mhz, 2304);
        let lspci = "00:02.0 VGA compatible controller: Intel Corporation Iris Plus Graphics 655 (rev 0c)\n01:00.0 3D controller: NVIDIA Corporation GP108M [GeForce MX150]\n02:00.0 Ethernet controller: Realtek Semiconductor Co., Ltd. RTL8111/8168\n";
        let gpus = parse_lspci_output(lspci);
        assert_eq!(gpus.len(), 2);
        assert!(gpus[0].contains("Iris Plus Graphics"));
        assert!(gpus[1].contains("GeForce MX150"));
        assert_eq!(gpu_name_from_pci_ids("0x8086", "0x1616"), "Intel Graphics (8086:1616)");
        assert!(gpu_name_from_pci_ids("0x1002", "0x67df").contains("AMD"));
        assert!(gpu_name_from_pci_ids("0x10de", "0x1c8d").contains("NVIDIA"));
    }
}

/// `ID=` from /etc/os-release (e.g. "debian", "rocky"), cached for the process.
fn os_release_id() -> String {
    static ID: std::sync::OnceLock<String> = std::sync::OnceLock::new();
    ID.get_or_init(|| {
        let txt = std::fs::read_to_string("/etc/os-release")
            .or_else(|_| std::fs::read_to_string("/usr/lib/os-release"))
            .unwrap_or_default();
        txt.lines()
            .find_map(|l| l.strip_prefix("ID="))
            .map(|v| v.trim().trim_matches('"').trim_matches('\'').to_lowercase())
            .unwrap_or_default()
    })
    .clone()
}
