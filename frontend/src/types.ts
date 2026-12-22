export type Role = 'admin' | 'operator' | 'viewer';
export type AuthMode = 'always' | 'once_per_device' | 'disabled';

export interface UserInfo {
  id: number;
  username: string;
  role: Role;
  created_at: string;
}

export interface AuthMe {
  user: UserInfo | null;
  needs_setup: boolean;
  auth_mode?: AuthMode;
  tailscale_auth: boolean;
}

export interface Health {
  status: string;
  version: string;
  hostname: string;
  needs_setup: boolean;
}

export interface DiskInfo {
  name: string;
  mount: string;
  fs: string;
  used_bytes: number;
  total_bytes: number;
}

export interface NetworkInfo {
  name: string;
  rx_bytes_sec: number;
  tx_bytes_sec: number;
  rx_total: number;
  tx_total: number;
}

export interface TempInfo {
  label: string;
  celsius: number;
}

export interface SystemSnapshot {
  timestamp: number;
  hostname: string;
  os_id?: string;
  os: string;
  kernel: string;
  uptime_secs: number;
  cpu_usage_pct: number;
  cpu_cores: number[];
  load_avg: [number, number, number] | number[];
  mem_used_bytes: number;
  mem_total_bytes: number;
  swap_used_bytes: number;
  swap_total_bytes: number;
  disks: DiskInfo[];
  networks: NetworkInfo[];
  temps: TempInfo[];
}

export interface HistoryPoint {
  timestamp: number;
  cpu_pct: number;
  mem_pct: number;
  net_rx: number;
  net_tx: number;
}

export type HistoryRange = '1h' | '24h' | '7d';

export interface TelemetryEnvelope {
  type: 'metrics' | 'alert' | string;
  data: SystemSnapshot | AlertEvent;
}

export type Engine = 'docker' | 'podman';

export interface RuntimeInfo {
  id: string;
  engine: Engine;
  scope: 'system' | 'rootless';
  owner: string;
  uid: number | null;
  socket: string;
  available: boolean;
  version: string | null;
  error: string | null;
}

export interface ContainerInfo {
  id: string;
  name: string;
  image: string;
  state: string;
  status: string;
  engine: Engine;
  runtime_id: string;
  owner: string;
  stack: string | null;
  compose_service?: string | null;
  health?: 'healthy' | 'unhealthy' | 'starting' | string | null;
  exit_code?: number | null;
  command?: string | null;
  mounts_count?: number;
  networks?: string[];
  ports: string[];
  created: number;
  update_available: boolean;
}

export type ContainerAction = 'start' | 'stop' | 'restart' | 'pause' | 'unpause' | 'kill' | 'remove';

export interface ContainerHealthLog {
  start: string;
  end: string;
  exit_code: number;
  output: string;
}

export interface ContainerMount {
  mount_type: string;
  source: string;
  destination: string;
  mode: string;
  rw: boolean;
  name: string | null;
}

export interface ContainerNetworkAttachment {
  name: string;
  network_id: string;
  ip_address: string;
  gateway: string;
  mac_address: string;
  aliases: string[];
}

export interface ContainerPortBinding {
  container_port: string;
  host_ip: string;
  host_port: string;
}

export interface ContainerInspect {
  id: string;
  name: string;
  runtime_id: string;
  engine: Engine;
  owner: string;
  image: string;
  image_id: string;
  state: string;
  running: boolean;
  paused: boolean;
  restarting: boolean;
  oom_killed: boolean;
  pid: number;
  exit_code: number;
  error: string;
  created: string;
  started_at: string;
  finished_at: string;
  restart_policy: string;
  restart_max_retries: number;
  restart_count: number;
  command: string[];
  entrypoint: string[];
  working_dir: string;
  user: string;
  hostname: string;
  network_mode: string;
  privileged: boolean;
  memory_limit_bytes: number;
  nano_cpus: number;
  pids_limit: number | null;
  health_status: string | null;
  health_failing_streak: number;
  health_test: string[];
  health_interval_ns: number;
  health_timeout_ns: number;
  health_retries: number;
  health_logs: ContainerHealthLog[];
  env: [string, string][];
  env_redacted: boolean;
  labels: Record<string, string>;
  mounts: ContainerMount[];
  networks: ContainerNetworkAttachment[];
  ports: ContainerPortBinding[];
  raw: Record<string, unknown>;
}

export interface ContainerStats {
  runtime_id: string;
  id: string;
  cpu_pct: number;
  mem_used_bytes: number;
  mem_limit_bytes: number;
  mem_pct: number;
  net_rx_bytes: number;
  net_tx_bytes: number;
  blk_read_bytes: number;
  blk_write_bytes: number;
  pids: number;
  read_at: string;
}

export interface ContainerTop {
  titles: string[];
  processes: string[][];
}

export interface ImageInfo {
  id: string;
  runtime_id: string;
  engine: Engine;
  owner: string;
  repo_tags: string[];
  repo_digests: string[];
  created: number;
  size_bytes: number;
  containers_count: number;
  used_by: string[];
  dangling: boolean;
}

export interface VolumeInfo {
  name: string;
  runtime_id: string;
  engine: Engine;
  owner: string;
  driver: string;
  mountpoint: string;
  scope: string;
  created_at: string;
  labels: Record<string, string>;
  size_bytes: number | null;
  ref_count: number | null;
  used_by: string[];
}

export interface ContainerNetworkInfo {
  id: string;
  name: string;
  runtime_id: string;
  engine: Engine;
  owner: string;
  driver: string;
  scope: string;
  internal: boolean;
  created: string;
  subnets: string[];
  gateways: string[];
  containers_count: number;
  container_names: string[];
  is_default: boolean;
}

export interface RuntimeDf {
  runtime_id: string;
  engine: Engine;
  owner: string;
  images_count: number;
  images_size_bytes: number;
  images_reclaimable_bytes: number;
  containers_count: number;
  containers_size_bytes: number;
  containers_reclaimable_bytes: number;
  volumes_count: number;
  volumes_size_bytes: number;
  volumes_reclaimable_bytes: number;
  build_cache_bytes: number;
  total_reclaimable_bytes: number;
}

export interface BulkActionItem {
  runtime_id: string;
  id: string;
  ok: boolean;
  error: string | null;
}

export type StackStatus = 'running' | 'partial' | 'stopped';

export interface StackInfo {
  name: string;
  path: string;
  engine: Engine;
  owner: string;
  status: StackStatus;
  compose_yaml: string;
  services_count: number;
  running_count?: number;
  container_count?: number;
  unhealthy_count?: number;
  update_available?: boolean;
  has_env_file?: boolean;
  services?: string[];
}

export interface PortMapping {
  host: number;
  container: number;
  proto: string;
}

export interface VolumeMapping {
  host: string;
  container: string;
  mode?: string;
}

export interface EnvVar {
  key: string;
  value: string;
  description?: string;
  required?: boolean;
  generate?: string;
}

export interface CatalogApp {
  id: string;
  name: string;
  tagline: string;
  category: string;
  image: string;
  tag: string;
  icon: string;
  ports: PortMapping[];
  volumes: VolumeMapping[];
  env: EnvVar[];
  recommended_engine: Engine;
  aliases?: string[];
  compose_yaml?: string | null;
  web_port?: number | null;
  notes?: string | null;
}

export interface HostPortInfo {
  port: number;
  proto: string;
}

export interface ImageInspectResult {
  image: string;
  tag: string;
  ports: PortMapping[];
  volumes: VolumeMapping[];
  env: EnvVar[];
  source: string;
  template_id?: string | null;
  web_port?: number | null;
  notes?: string | null;
}

export interface GitHubResolveResult {
  name: string;
  image: string;
  tag: string;
  description: string;
  ports: PortMapping[];
  volumes: VolumeMapping[];
  env: EnvVar[];
  restart_policy: string;
  compose_yaml?: string | null;
  web_port?: number | null;
  readme?: string | null;
  source_url?: string | null;
  source_kind: string;
  notes?: string | null;
}

export interface DeployedContainerCheck {
  id: string;
  runtime_id: string;
  name: string;
  state: string;
  status: string;
  exit_code?: number | null;
  restart_count: number;
  ports: string[];
  crashed: boolean;
}

export interface HubSearchResult {
  name: string;
  publisher?: string;
  description: string;
  logo_url?: string | null;
  star_count: number;
  pull_count: number;
  pull_count_label?: string | null;
  is_official: boolean;
  is_verified?: boolean;
  is_open_source?: boolean;
  is_automated: boolean;
  categories?: string[];
  architectures?: string[];
  updated_at?: string | null;
}

export interface HubRepoDetail {
  name: string;
  namespace: string;
  description: string;
  full_description: string;
  star_count: number;
  pull_count: number;
  last_updated: string | null;
  hub_url: string;
}

export interface HubTag {
  name: string;
  last_updated: string | null;
  full_size: number | null;
}

export interface DeployPayload {
  name: string;
  image: string;
  tag: string;
  engine: Engine;
  owner: string | null;
  ports: PortMapping[];
  volumes: VolumeMapping[];
  env: { key: string; value: string }[];
  restart_policy: string;
  compose_yaml?: string;
  env_file?: string;
}

export interface ContainerUpdate {
  runtime_id: string;
  container_id: string;
  name: string;
  image: string;
  engine: string;
  local_digest: string | null;
  remote_digest: string | null;
  update_available: boolean;
  checked_at: string | null;
}

export interface HostPackages {
  manager: string | null;
  pending_count: number;
  checked_at: string | null;
}

export interface UpdatesResponse {
  containers: ContainerUpdate[];
  host_packages: HostPackages;
  check_interval_hours?: number;
  last_checked_at?: string | null;
  next_check_at?: string | null;
}

export interface SettingsResponse {
  update_check_interval_hours: number;
  terminal_idle_timeout_minutes: number;
  file_manager_idle_timeout_hours?: number;
  last_update_check_at: string | null;
  next_update_check_at: string | null;
  dsd_auto_update: boolean;
  host_auto_update: boolean;
  hostname: string;
  auth_mode?: AuthMode;
}

export interface HostUpdateStatus {
  running: boolean;
  manager: string | null;
  started_at: string | null;
  finished_at: string | null;
  success: boolean | null;
  exit_code: number | null;
  output: string;
  error: string | null;
}

export interface HostUpdateApplyResponse {
  ok: boolean;
  started: boolean;
  manager: string | null;
  status: HostUpdateStatus;
}

export interface HardwareDisk {
  name: string;
  model: string | null;
  size_bytes: number;
  kind: string | null;
  transport: string | null;
}

export interface HardwareNic {
  name: string;
  mac: string | null;
  speed_mbps: number | null;
  state: string | null;
}

export interface HardwareSpecs {
  cpu_model: string;
  cpu_arch: string;
  physical_cores: number;
  logical_cores: number;
  cpu_mhz: number | null;
  memory_total_bytes: number;
  swap_total_bytes: number;
  memory_type: string | null;
  memory_speed_mts: number | null;
  board_vendor: string | null;
  board_name: string | null;
  bios_version: string | null;
  gpus: string[];
  disks: HardwareDisk[];
  nics: HardwareNic[];
  os_name: string;
  kernel: string;
}

export interface SelfUpdateStatus {
  current_version: string;
  latest_version: string | null;
  update_available: boolean;
  release_url: string | null;
  release_notes: string | null;
  skipped_version: string | null;
  auto_update: boolean;
  updating: boolean;
  last_checked_at: string | null;
  error: string | null;
}

export interface SelfUpdateApplyResponse {
  ok: boolean;
  restarting: boolean;
  version: string;
}

export interface PodContainerInfo {
  id: string;
  name: string;
  status: string;
  state?: string;
  image?: string;
  [key: string]: unknown;
}

export interface PodInfo {
  id: string;
  name: string;
  status: string;
  runtime_id: string;
  owner: string;
  created: string;
  infra_id: string;
  labels: Record<string, string>;
  containers: (PodContainerInfo | string)[];
  state?: string;
  engine?: string;
  ports?: string[];
  [key: string]: unknown;
}

export type PodAction = 'start' | 'stop' | 'restart' | 'remove';

export interface TerminalSessionInfo {
  id: string;
  mode: 'host' | 'container' | 'user';
  runtime_id: string | null;
  container_id: string | null;
  user?: string | null;
  label: string;
  sublabel: string;
  created_at: number;
  last_activity: number;
  idle_secs: number;
  alive: boolean;
}

export interface TailscaleNode {
  hostname: string;
  dns_name: string;
  ips: string[];
  os: string;
  online: boolean;
}

export interface TailscalePeer {
  id: string;
  hostname: string;
  dns_name: string;
  ips: string[];
  os: string;
  online: boolean;
  direct: boolean;
  relay: string | null;
  last_seen: string | null;
  exit_node: boolean;
}

export interface TailscaleStatus {
  installed: boolean;
  daemon_running: boolean;
  backend_state: 'Running' | 'NeedsLogin' | 'Stopped' | 'NotInstalled' | string;
  self_node: TailscaleNode | null;
  auth_url: string | null;
  serve_enabled: boolean;
  serve_url: string | null;
  peers: TailscalePeer[];
}

export interface TailscaleLoginResponse {
  auth_url: string | null;
  backend_state: string;
  message: string;
}

export interface HostUser {
  username: string;
  uid: number;
  gid: number;
  home: string;
  shell: string;
  groups: string[];
  linger: boolean;
  has_podman_socket: boolean;
  ssh_keys_count: number;
  is_sudoer?: boolean;
}

export interface ShellOption {
  name: string;
  path: string;
  installed: boolean;
  installable: boolean;
  package: string;
}

export interface SystemdUnit {
  name: string;
  load: string;
  active: string;
  sub: string;
  description: string;
}

export interface HostUserServices {
  podman_containers: ContainerInfo[];
  systemd_user_units: SystemdUnit[];
}

export interface AuditEntry {
  id: number;
  username: string;
  action: string;
  target: string;
  created_at: string;
}

export interface DsdUsersResponse {
  users: UserInfo[];
  audit_log: AuditEntry[];
}

export interface Bookmark {
  id: number;
  name: string;
  url: string;
  category: string;
  icon: string;
  check_enabled: boolean;
  status: 'up' | 'down' | 'unknown';
  latency_ms: number | null;
  uptime_24h: number | null;
}

export interface BookmarkPayload {
  name: string;
  url: string;
  category: string;
  icon: string;
  check_enabled: boolean;
}

export interface ProxmoxNode {
  node?: string;
  name?: string;
  status?: string;
  cpu?: number;
  mem?: number;
  maxmem?: number;
  uptime?: number;
  [key: string]: unknown;
}

export interface ProxmoxGuest {
  vmid: number;
  name: string;
  node: string;
  kind: 'qemu' | 'lxc' | string;
  status: string;
  cpu: number;
  mem: number;
  maxmem: number;
}

export interface ProxmoxStatus {
  configured: boolean;
  connected: boolean;
  nodes: ProxmoxNode[];
  guests: ProxmoxGuest[];
}

export interface AlertRule {
  id: number;
  name?: string;
  metric?: string;
  operator?: string;
  threshold?: number;
  duration_secs?: number;
  severity?: string;
  enabled?: boolean;
  created_at?: string;
  [key: string]: unknown;
}

export interface AlertEvent {
  id?: number;
  rule_id?: number;
  rule_name?: string;
  name?: string;
  metric?: string;
  severity?: string;
  status?: string;
  message?: string;
  value?: number;
  threshold?: number;
  triggered_at?: string;
  created_at?: string;
  resolved?: boolean;
  resolved_at?: string | null;
  [key: string]: unknown;
}

export interface WebhookConfig {
  id: number;
  name?: string;
  kind?: string;
  type?: string;
  channel_type?: string;
  url?: string;
  target_url?: string;
  webhook_url?: string;
  enabled?: boolean;
  created_at?: string;
  [key: string]: unknown;
}

export interface AlertsResponse {
  rules: AlertRule[];
  events: AlertEvent[];
  webhooks: WebhookConfig[];
}

export type FileSortKey = 'name' | 'modified' | 'size' | 'type';
export type FileSortDir = 'asc' | 'desc';
export type FileViewMode = 'list' | 'grid';

export interface FileAccount {
  username: string;
  uid: number;
  gid: number;
  home: string;
  shell: string;
  is_default: boolean;
  has_podman_socket: boolean;
  accessible: boolean;
}

export interface FileAccountsResponse {
  default_account: string;
  is_root: boolean;
  stacks_dir: string;
  accounts: FileAccount[];
}

export interface FileRootShortcut {
  label: string;
  path: string;
}

export interface FileEntry {
  name: string;
  path: string;
  kind: 'dir' | 'file' | 'symlink' | 'other';
  size: number;
  size_partial?: boolean;
  modified_ms: number;
  mode: number;
  perms: string;
  owner: string;
  group: string;
  is_hidden: boolean;
  is_symlink: boolean;
  symlink_target: string | null;
  ext: string;
  mime: string;
  is_image: boolean;
  is_text: boolean;
}

export interface FileListResponse {
  mounts?: { path: string; kind: string; writable: boolean }[];
  running?: boolean;
  can_modify?: boolean;
  writable?: boolean;
  account: string;
  current_path: string;
  parent_path: string | null;
  home: string;
  roots: FileRootShortcut[];
  entries: FileEntry[];
  total_count: number;
  filtered_count: number;
  total_size_bytes: number;
  max_entry_size: number;
}

export interface FilePreviewResponse {
  path: string;
  name: string;
  kind: 'image' | 'text' | 'binary' | 'dir' | 'other';
  size: number;
  size_partial?: boolean;
  item_count?: number | null;
  modified_ms: number;
  perms: string;
  owner: string;
  group: string;
  mime: string;
  raw_url: string;
  download_url: string;
  content?: string | null;
  encoding?: string | null;
  truncated?: boolean;
}

export interface FileAccountViewState {
  account: string;
  currentPath: string;
  history: string[];
  historyIndex: number;
  viewMode: FileViewMode;
  sortKey: FileSortKey;
  sortDir: FileSortDir;
  showHidden: boolean;
}

export interface FileTabState extends FileAccountViewState {
  id: string;
}

export interface FileAccountWorkspace {
  account: string;
  tabs: FileTabState[];
  activeTabId: string;
}

export interface FileManagerPersistedState {
  activeAccount: string;
  openAccounts: string[];
  lastActivity?: number;
  workspaces?: Record<string, FileAccountWorkspace>;
  /** Legacy v1 shape migrated automatically on hydration. */
  tabs?: Record<string, FileAccountViewState>;
}
