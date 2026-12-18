use crate::models::*;
use std::collections::HashMap;
use sysinfo::{Components, Disks, Networks, System};

pub struct Sampler {
    sys: System,
    networks: Networks,
    disks: Disks,
    components: Components,
    prev_net: HashMap<String, (u64, u64)>,
    prev_at: std::time::Instant,
    cpu_primed: bool,
}

impl Sampler {
    pub fn new() -> Self {
        Self {
            sys: System::new(),
            networks: Networks::new_with_refreshed_list(),
            disks: Disks::new_with_refreshed_list(),
            components: Components::new_with_refreshed_list(),
            prev_net: HashMap::new(),
            prev_at: std::time::Instant::now(),
            cpu_primed: false,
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

        let mut networks = Vec::new();
        let mut cur_net: HashMap<String, (u64, u64)> = HashMap::new();
        for (name, data) in self.networks.iter() {
            let rx = data.received();
            let tx = data.transmitted();
            cur_net.insert(name.clone(), (rx, tx));
            let (prx, ptx) = self.prev_net.get(name).copied().unwrap_or((rx, tx));
            let rx_rate = (rx.saturating_sub(prx) as f64 / elapsed) as u64;
            let tx_rate = (tx.saturating_sub(ptx) as f64 / elapsed) as u64;
            if name != "lo" || rx > 0 {
                networks.push(NetworkInfo { name: name.clone(), rx_bytes_sec: rx_rate, tx_bytes_sec: tx_rate, rx_total: rx, tx_total: tx });
            }
        }
        self.prev_net = cur_net;
        self.prev_at = now;

        let mut disks = Vec::new();
        for d in self.disks.iter() {
            let total = d.total_space();
            let avail = d.available_space();
            if total == 0 { continue; }
            let name = d.name().to_string_lossy().into_owned();
            disks.push(DiskInfo {
                name,
                mount: d.mount_point().to_string_lossy().into_owned(),
                fs: d.file_system().to_string_lossy().into_owned(),
                used_bytes: total.saturating_sub(avail),
                total_bytes: total,
            });
        }
        // De-duplicate by mount point (bind mounts etc.)
        let mut seen = std::collections::HashSet::new();
        disks.retain(|d| seen.insert(d.mount.clone()));

        let mut temps = Vec::new();
        for c in self.components.iter() {
            if let Some(t) = c.temperature() {
                temps.push(TempInfo { label: c.label().to_string(), celsius: t });
            }
        }
        temps.sort_by(|a, b| a.label.cmp(&b.label));
        temps.truncate(32);

        let load = System::load_average();
        let os = {
            let name = System::name().unwrap_or_else(|| "Linux".into());
            match System::long_os_version() {
                Some(v) if !v.is_empty() && v != name => {
                    let v = v.strip_prefix(&format!("{name} ")).unwrap_or(&v).to_string();
                    if v == name || v.is_empty() { name } else { format!("{name} {v}").replace(" Linux ", " ") }
                }
                _ => name,
            }
        };

        SystemSnapshot {
            timestamp: now_ts(),
            hostname: System::host_name().unwrap_or_else(|| "server".into()),
            os,
            kernel: System::kernel_version().unwrap_or_default(),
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

        let envelope = serde_json::json!({ "type": "metrics", "data": snap }).to_string();
        let _ = state.telemetry.send(envelope);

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
                    if let Ok(j) = serde_json::to_string(&serde_json::json!({ "type": "alert", "data": ev })) {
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
