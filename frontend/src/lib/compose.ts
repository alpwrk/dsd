import { parse, stringify } from 'yaml';

export interface ComposeEnvRow {
  key: string;
  value: string;
}

export interface ComposeService {
  id: string;
  name: string;
  image: string;
  container_name: string;
  restart: string;
  command: string;
  ports: string[];
  volumes: string[];
  env: ComposeEnvRow[];
  extra: Record<string, unknown>;
}

export interface ComposeModel {
  services: ComposeService[];
  extra: Record<string, unknown>;
}

let serviceCounter = 0;

export function nextServiceId(): string {
  serviceCounter += 1;
  return `svc-${serviceCounter}`;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const KNOWN_SERVICE_KEYS = new Set([
  'image',
  'container_name',
  'restart',
  'command',
  'ports',
  'volumes',
  'environment',
]);

function parseEnvironment(raw: unknown): ComposeEnvRow[] {
  if (Array.isArray(raw)) {
    return raw.map((item) => {
      const str = typeof item === 'string' ? item : String(item ?? '');
      const eq = str.indexOf('=');
      if (eq === -1) return { key: str, value: '' };
      return { key: str.slice(0, eq), value: str.slice(eq + 1) };
    });
  }
  if (isRecord(raw)) {
    return Object.entries(raw).map(([key, val]) => ({
      key,
      value: val === null || val === undefined ? '' : String(val),
    }));
  }
  return [];
}

function stringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((item) => {
    if (typeof item === 'string') return item;
    if (isRecord(item)) {
      // Long syntax, e.g. ports: {published, target, protocol} or
      // volumes: {type, source, target, read_only}. Flatten to short syntax
      // instead of corrupting it as "[object Object]".
      const published = item.published ?? item.host_port;
      const source = item.source ?? item.src;
      const target = item.target ?? item.dst ?? item.container_port;
      const left = published ?? source;
      const right = target;
      if (left !== undefined && right !== undefined) {
        const suffix = item.read_only ? ':ro' : item.protocol ? `/${String(item.protocol)}` : '';
        return `${left}:${right}${suffix}`;
      }
      if (right !== undefined) return String(right);
      return '';
    }
    return String(item ?? '');
  }).filter(Boolean);
}

export function parseCompose(text: string, makeId: () => string = nextServiceId): ComposeModel {
  let doc: unknown;
  try {
    doc = parse(text);
  } catch (err) {
    throw new Error(`YAML syntax error: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!isRecord(doc)) {
    throw new Error('compose.yaml must be a YAML mapping with a top-level "services" section.');
  }
  const rawServices = doc.services;
  if (!isRecord(rawServices)) {
    throw new Error('compose.yaml must define a top-level "services" mapping.');
  }
  const extra: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(doc)) {
    if (key !== 'services') extra[key] = value;
  }
  const services: ComposeService[] = Object.entries(rawServices).map(([name, rawCfg]) => {
    const cfg = isRecord(rawCfg) ? rawCfg : {};
    const serviceExtra: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(cfg)) {
      if (!KNOWN_SERVICE_KEYS.has(key)) serviceExtra[key] = value;
    }
    let command = '';
    if (typeof cfg.command === 'string') command = cfg.command;
    else if (Array.isArray(cfg.command)) command = cfg.command.map((c) => String(c)).join(' ');
    return {
      id: makeId(),
      name,
      image: typeof cfg.image === 'string' ? cfg.image : cfg.image ? String(cfg.image) : '',
      container_name: typeof cfg.container_name === 'string' ? cfg.container_name : '',
      restart: typeof cfg.restart === 'string' ? cfg.restart : '',
      command,
      ports: stringList(cfg.ports),
      volumes: stringList(cfg.volumes),
      env: parseEnvironment(cfg.environment),
      extra: serviceExtra,
    };
  });
  return { services, extra };
}

export function serializeCompose(model: ComposeModel): string {
  const services: Record<string, unknown> = {};
  for (const svc of model.services) {
    const name = svc.name.trim();
    if (!name) continue;
    const obj: Record<string, unknown> = {};
    if (svc.image.trim()) obj.image = svc.image.trim();
    if (svc.container_name.trim()) obj.container_name = svc.container_name.trim();
    if (svc.restart.trim()) obj.restart = svc.restart.trim();
    if (svc.command.trim()) obj.command = svc.command.trim();
    const ports = svc.ports.map((p) => p.trim()).filter(Boolean);
    if (ports.length > 0) obj.ports = ports;
    const volumes = svc.volumes.map((v) => v.trim()).filter(Boolean);
    if (volumes.length > 0) obj.volumes = volumes;
    const env = svc.env
      .filter((e) => e.key.trim())
      .map((e) => `${e.key.trim()}=${e.value}`);
    if (env.length > 0) obj.environment = env;
    for (const [key, value] of Object.entries(svc.extra ?? {})) {
      if (!(key in obj)) obj[key] = value;
    }
    services[name] = obj;
  }
  const top: Record<string, unknown> = { ...model.extra, services };
  return stringify(top, { lineWidth: 0 });
}

export function emptyService(name = 'app'): ComposeService {
  return {
    id: nextServiceId(),
    name,
    image: '',
    container_name: '',
    restart: 'unless-stopped',
    command: '',
    ports: [],
    volumes: [],
    env: [],
    extra: {},
  };
}

export const DEFAULT_COMPOSE_TEMPLATE = `services:
  app:
    image: docker.io/library/nginx:alpine
    container_name: app
    restart: unless-stopped
    ports:
      - "8080:80/tcp"
    volumes:
      - /srv/app/data:/usr/share/nginx/html
    environment:
      - TZ=UTC
`;

export function parseValidationError(text: string): string | null {
  try {
    const doc = parse(text);
    if (!isRecord(doc)) return 'compose.yaml must be a YAML mapping with a top-level "services" section.';
    if (!isRecord(doc.services)) return 'compose.yaml must define a top-level "services" mapping.';
    const entries = Object.entries(doc.services);
    if (entries.length === 0) return 'Add at least one service under "services".';
    for (const [name, cfg] of entries) {
      if (!isRecord(cfg)) return `Service "${name}" must be a mapping.`;
    }
    return null;
  } catch (err) {
    return `YAML syntax error: ${err instanceof Error ? err.message : String(err)}`;
  }
}
