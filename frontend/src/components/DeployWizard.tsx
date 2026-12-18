import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { stringify } from 'yaml';
import { Check, Container, Plus, Rocket, Server, X } from 'lucide-react';
import { api, getErrorMessage } from '../lib/api';
import { classNames, sanitizeName } from '../lib/format';
import type {
  DeployPayload,
  Engine,
  EnvVar,
  PortMapping,
  RuntimeInfo,
  VolumeMapping,
} from '../types';
import {
  Button,
  CopyButton,
  Field,
  IconButton,
  Modal,
  Notice,
  Toggle,
} from './ui';
import { TagPicker, hubRepoForTags } from './TagPicker';
import { useToast } from './Toast';

export interface DeploySeed {
  name: string;
  image: string;
  tag?: string;
  engine?: Engine;
  owner?: string | null;
  ports?: PortMapping[];
  volumes?: VolumeMapping[];
  env?: EnvVar[];
  description?: string;
}

interface PortRow {
  id: number;
  host: string;
  container: string;
  proto: 'tcp' | 'udp';
}

interface VolumeRow {
  id: number;
  host: string;
  container: string;
}

interface EnvRow {
  id: number;
  key: string;
  value: string;
  description?: string;
}

function splitImageTag(image: string, fallbackTag: string): { repo: string; tag: string } {
  const lastSlash = image.lastIndexOf('/');
  const lastColon = image.lastIndexOf(':');
  if (lastColon > lastSlash) {
    // An explicit :tag in the image wins over the generic fallback.
    return { repo: image.slice(0, lastColon), tag: image.slice(lastColon + 1) || fallbackTag || 'latest' };
  }
  return { repo: image, tag: fallbackTag || 'latest' };
}

export function buildComposePreview(payload: DeployPayload): string {
  const serviceName = sanitizeName(payload.name);
  const service: Record<string, unknown> = {
    image: `${payload.image}:${payload.tag}`,
    container_name: sanitizeName(payload.name),
    restart: payload.restart_policy || 'unless-stopped',
  };
  if (payload.ports.length > 0) {
    service.ports = payload.ports.map((p) => `${p.host}:${p.container}/${p.proto || 'tcp'}`);
  }
  if (payload.volumes.length > 0) {
    service.volumes = payload.volumes.map((v) => `${v.host}:${v.container}`);
  }
  if (payload.env.length > 0) {
    service.environment = payload.env.map((e) => `${e.key}=${e.value}`);
  }
  return stringify({ services: { [serviceName]: service } });
}

export function DeployWizard({
  seed,
  onClose,
  onDeployed,
}: {
  seed: DeploySeed;
  onClose: () => void;
  onDeployed?: (payload: DeployPayload) => void;
}) {
  const toast = useToast();
  const datalistId = useId();
  const rowId = useRef(1);
  const initial = useMemo(() => splitImageTag(seed.image, seed.tag ?? 'latest'), [seed.image, seed.tag]);

  const [name, setName] = useState(() => sanitizeName(seed.name || initial.repo.split('/').pop() || 'app'));
  const [engine, setEngine] = useState<Engine>(seed.engine ?? 'podman');
  const [owner, setOwner] = useState(seed.owner ?? 'root');
  const [tag, setTag] = useState(initial.tag);
  const [runtimes, setRuntimes] = useState<RuntimeInfo[]>([]);
  const [portRows, setPortRows] = useState<PortRow[]>(() =>
    (seed.ports ?? []).map((p) => ({
      id: rowId.current++,
      host: String(p.host || ''),
      container: String(p.container || ''),
      proto: p.proto === 'udp' ? 'udp' : 'tcp',
    })),
  );
  const [volumeRows, setVolumeRows] = useState<VolumeRow[]>(() =>
    (seed.volumes ?? []).map((v) => ({ id: rowId.current++, host: v.host, container: v.container })),
  );
  const [envRows, setEnvRows] = useState<EnvRow[]>(() =>
    (seed.env ?? []).map((e) => ({
      id: rowId.current++,
      key: e.key,
      value: e.value,
      description: e.description,
    })),
  );
  const [restartPolicy, setRestartPolicy] = useState('unless-stopped');
  const [deploying, setDeploying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<{ runtimes: RuntimeInfo[] }>('/api/runtimes')
      .then((res) => {
        if (!cancelled) setRuntimes(res.runtimes ?? []);
      })
      .catch(() => {
        /* owner suggestions are optional */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const ownerOptions = useMemo(() => {
    const set = new Set<string>(['root']);
    for (const r of runtimes) {
      if (r.owner) set.add(r.owner);
    }
    return Array.from(set);
  }, [runtimes]);

  const composeImage = `${initial.repo}:${tag || 'latest'}`;

  const { payload, validationError } = useMemo((): {
    payload: DeployPayload;
    validationError: string | null;
  } => {
    const cleanName = sanitizeName(name);
    if (!cleanName) return { payload: null as unknown as DeployPayload, validationError: 'Container name is required.' };
    if (!initial.repo.trim()) return { payload: null as unknown as DeployPayload, validationError: 'Image repository is required.' };
    if (!tag.trim()) return { payload: null as unknown as DeployPayload, validationError: 'Image tag is required.' };

    const ports: PortMapping[] = [];
    for (const row of portRows) {
      if (!row.host.trim() && !row.container.trim()) continue;
      const host = Number(row.host);
      const container = Number(row.container);
      if (!Number.isInteger(host) || host < 1 || host > 65535 || !Number.isInteger(container) || container < 1 || container > 65535) {
        return {
          payload: null as unknown as DeployPayload,
          validationError: 'Ports must be whole numbers between 1 and 65535.',
        };
      }
      ports.push({ host, container, proto: row.proto });
    }
    const volumes: VolumeMapping[] = [];
    for (const row of volumeRows) {
      if (!row.host.trim() && !row.container.trim()) continue;
      if (!row.host.trim() || !row.container.trim()) {
        return {
          payload: null as unknown as DeployPayload,
          validationError: 'Each volume needs both a host path and a container path.',
        };
      }
      volumes.push({ host: row.host.trim(), container: row.container.trim() });
    }
    const env: { key: string; value: string }[] = [];
    for (const row of envRows) {
      if (!row.key.trim() && !row.value.trim()) continue;
      if (!row.key.trim()) {
        return { payload: null as unknown as DeployPayload, validationError: 'Environment variables need a key.' };
      }
      env.push({ key: row.key.trim(), value: row.value });
    }
    return {
      payload: {
        name: cleanName,
        image: initial.repo.trim(),
        tag: tag.trim(),
        engine,
        owner: engine === 'podman' ? owner.trim() || 'root' : null,
        ports,
        volumes,
        env,
        restart_policy: restartPolicy,
      },
      validationError: null,
    };
  }, [name, initial.repo, tag, portRows, volumeRows, envRows, engine, owner, restartPolicy]);

  const preview = useMemo(() => {
    if (validationError) {
      return stringify({
        services: {
          [sanitizeName(name) || 'app']: { image: composeImage, restart: restartPolicy },
        },
      });
    }
    return buildComposePreview(payload);
  }, [validationError, payload, name, composeImage, restartPolicy]);

  const handleDeploy = async () => {
    if (validationError) {
      setError(validationError);
      return;
    }
    setError(null);
    setDeploying(true);
    try {
      const res = await api<{ deployed?: boolean; saved?: boolean; output?: string }>('/api/appstore/deploy', {
        method: 'POST',
        body: payload,
      });
      if (res.deployed === false) {
        // The stack was saved, but `compose up` failed (e.g. engine not installed).
        const detail = (res.output || '').trim();
        const msg = detail
          ? `Stack saved, but ${payload.engine} could not start it. ${detail}`
          : `Stack saved, but ${payload.engine} could not start it. Check that the engine is installed and running.`;
        setError(msg);
        toast.error('Saved but not started', msg);
        return;
      }
      toast.success(`Deployed ${payload.name}`, `${payload.image}:${payload.tag} on ${payload.engine}`);
      onDeployed?.(payload);
      onClose();
    } catch (err) {
      const msg = getErrorMessage(err);
      setError(msg);
      toast.error('Deployment failed', msg);
    } finally {
      setDeploying(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={`Deploy ${seed.name}`}
      description={seed.description ?? `${initial.repo}:${tag || 'latest'}`}
      icon={Rocket}
      size="xl"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={deploying}>
            Cancel
          </Button>
          <Button
            variant="primary"
            icon={Rocket}
            loading={deploying}
            onClick={() => void handleDeploy()}
            disabled={Boolean(validationError)}
          >
            {deploying ? 'Deploying…' : 'Deploy'}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        {seed.description && (
          <div className="rounded-xl border border-white/[0.07] bg-white/[0.025] px-3.5 py-2.5 font-mono text-xs text-zinc-400">
            {composeImage}
          </div>
        )}

        {/* Name + Engine */}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Container / stack name" htmlFor="deploy-name" hint="Used for the compose service name and container name.">
            <input
              id="deploy-name"
              className="input mono"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="my-app"
              disabled={deploying}
            />
          </Field>
          <Field label="Image tag" htmlFor="deploy-tag" hint={`Repository: ${hubRepoForTags(initial.repo)}`}>
            <TagPicker repo={initial.repo} value={tag} onChange={setTag} id="deploy-tag" />
          </Field>
        </div>

        {/* Engine picker */}
        <div>
          <span className="label">Container engine</span>
          <div className="grid gap-2.5 sm:grid-cols-2">
            {(['podman', 'docker'] as Engine[]).map((eng) => {
              const active = engine === eng;
              return (
                <button
                  key={eng}
                  type="button"
                  onClick={() => setEngine(eng)}
                  disabled={deploying}
                  className={classNames(
                    'flex items-start gap-3 rounded-xl border p-3 text-left transition-all',
                    active
                      ? eng === 'podman'
                        ? 'border-violet-500/45 bg-violet-500/[0.09] ring-1 ring-violet-500/20'
                        : 'border-sky-500/45 bg-sky-500/[0.09] ring-1 ring-sky-500/20'
                      : 'border-white/10 bg-white/[0.02] hover:border-white/20 hover:bg-white/[0.04]',
                  )}
                >
                  <div
                    className={classNames(
                      'mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border',
                      eng === 'podman'
                        ? 'border-violet-500/25 bg-violet-500/10 text-violet-300'
                        : 'border-sky-500/25 bg-sky-500/10 text-sky-300',
                    )}
                  >
                    {eng === 'podman' ? <Container className="size-4" /> : <Server className="size-4" />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-semibold capitalize text-zinc-100">{eng}</span>
                      {active && <Check className={eng === 'podman' ? 'size-4 text-violet-300' : 'size-4 text-sky-300'} />}
                    </div>
                    <p className="mt-0.5 text-xs leading-relaxed text-zinc-500">
                      {eng === 'podman'
                        ? 'Daemonless & rootless-friendly. The recommended default for homelabs.'
                        : 'Runs through the Docker Engine system socket.'}
                    </p>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Linux owner */}
        {engine === 'podman' ? (
          <Field
            label="Target Linux owner"
            htmlFor="deploy-owner"
            hint="Root deploys rootful Podman. Enter a Linux user (e.g. a detected rootless socket owner) to deploy into their rootless Podman."
          >
            <input
              id="deploy-owner"
              className="input mono"
              list={datalistId}
              value={owner}
              onChange={(e) => setOwner(e.target.value)}
              placeholder="root"
              disabled={deploying}
            />
            <datalist id={datalistId}>
              {ownerOptions.map((o) => (
                <option key={o} value={o} />
              ))}
            </datalist>
          </Field>
        ) : (
          <div className="rounded-xl border border-white/[0.07] bg-white/[0.02] px-3.5 py-3 text-xs text-zinc-500">
            Docker deploys always run through the system Docker socket as <span className="font-mono text-zinc-300">root</span>.
          </div>
        )}

        {/* Ports */}
        <div>
          <div className="mb-2 flex items-center justify-between">
            <div>
              <span className="text-xs font-medium text-zinc-300">Ports</span>
              <p className="text-[11px] text-zinc-500">Publish host ports to container ports.</p>
            </div>
            <Button
              size="xs"
              variant="secondary"
              icon={Plus}
              disabled={deploying}
              onClick={() =>
                setPortRows((rows) => [...rows, { id: rowId.current++, host: '', container: '', proto: 'tcp' }])
              }
            >
              Add port
            </Button>
          </div>
          {portRows.length === 0 ? (
            <p className="rounded-lg border border-dashed border-white/[0.07] px-3 py-2.5 text-xs text-zinc-600">
              No published ports.
            </p>
          ) : (
            <div className="space-y-1.5">
              {portRows.map((row, i) => (
                <div key={row.id} className="flex items-center gap-1.5">
                  <input
                    className="input mono h-8 min-w-0 flex-1 px-2 text-xs"
                    placeholder="Host port"
                    inputMode="numeric"
                    value={row.host}
                    onChange={(e) =>
                      setPortRows((rows) =>
                        rows.map((r, idx) => (idx === i ? { ...r, host: e.target.value.replace(/[^\d]/g, '') } : r)),
                      )
                    }
                    aria-label="Host port"
                  />
                  <span className="shrink-0 text-zinc-600">→</span>
                  <input
                    className="input mono h-8 min-w-0 flex-1 px-2 text-xs"
                    placeholder="Container port"
                    inputMode="numeric"
                    value={row.container}
                    onChange={(e) =>
                      setPortRows((rows) =>
                        rows.map((r, idx) =>
                          idx === i ? { ...r, container: e.target.value.replace(/[^\d]/g, '') } : r,
                        ),
                      )
                    }
                    aria-label="Container port"
                  />
                  <select
                    className="input mono h-8 w-[76px] px-2 text-xs"
                    value={row.proto}
                    onChange={(e) =>
                      setPortRows((rows) =>
                        rows.map((r, idx) =>
                          idx === i ? { ...r, proto: e.target.value === 'udp' ? 'udp' : 'tcp' } : r,
                        ),
                      )
                    }
                    aria-label="Protocol"
                  >
                    <option value="tcp">tcp</option>
                    <option value="udp">udp</option>
                  </select>
                  <IconButton
                    label="Remove port"
                    icon={X}
                    tone="danger"
                    disabled={deploying}
                    onClick={() => setPortRows((rows) => rows.filter((_, idx) => idx !== i))}
                  />
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Volumes */}
        <div>
          <div className="mb-2 flex items-center justify-between">
            <div>
              <span className="text-xs font-medium text-zinc-300">Volumes</span>
              <p className="text-[11px] text-zinc-500">Persist data between container recreations.</p>
            </div>
            <Button
              size="xs"
              variant="secondary"
              icon={Plus}
              disabled={deploying}
              onClick={() => setVolumeRows((rows) => [...rows, { id: rowId.current++, host: '', container: '' }])}
            >
              Add volume
            </Button>
          </div>
          {volumeRows.length === 0 ? (
            <p className="rounded-lg border border-dashed border-white/[0.07] px-3 py-2.5 text-xs text-zinc-600">
              No mounted volumes.
            </p>
          ) : (
            <div className="space-y-1.5">
              {volumeRows.map((row, i) => (
                <div key={row.id} className="flex items-center gap-1.5">
                  <input
                    className="input mono h-8 min-w-0 flex-1 px-2 text-xs"
                    placeholder="/host/path"
                    value={row.host}
                    onChange={(e) =>
                      setVolumeRows((rows) => rows.map((r, idx) => (idx === i ? { ...r, host: e.target.value } : r)))
                    }
                    aria-label="Host path"
                  />
                  <span className="shrink-0 text-zinc-600">→</span>
                  <input
                    className="input mono h-8 min-w-0 flex-1 px-2 text-xs"
                    placeholder="/container/path"
                    value={row.container}
                    onChange={(e) =>
                      setVolumeRows((rows) =>
                        rows.map((r, idx) => (idx === i ? { ...r, container: e.target.value } : r)),
                      )
                    }
                    aria-label="Container path"
                  />
                  <IconButton
                    label="Remove volume"
                    icon={X}
                    tone="danger"
                    disabled={deploying}
                    onClick={() => setVolumeRows((rows) => rows.filter((_, idx) => idx !== i))}
                  />
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Env */}
        <div>
          <div className="mb-2 flex items-center justify-between">
            <div>
              <span className="text-xs font-medium text-zinc-300">Environment variables</span>
              <p className="text-[11px] text-zinc-500">Passed to the container at runtime.</p>
            </div>
            <Button
              size="xs"
              variant="secondary"
              icon={Plus}
              disabled={deploying}
              onClick={() => setEnvRows((rows) => [...rows, { id: rowId.current++, key: '', value: '' }])}
            >
              Add variable
            </Button>
          </div>
          {envRows.length === 0 ? (
            <p className="rounded-lg border border-dashed border-white/[0.07] px-3 py-2.5 text-xs text-zinc-600">
              No environment variables.
            </p>
          ) : (
            <div className="space-y-1.5">
              {envRows.map((row, i) => (
                <div key={row.id}>
                  <div className="flex items-center gap-1.5">
                    <input
                      className="input mono h-8 min-w-0 flex-1 px-2 text-xs"
                      placeholder="KEY"
                      value={row.key}
                      onChange={(e) =>
                        setEnvRows((rows) => rows.map((r, idx) => (idx === i ? { ...r, key: e.target.value } : r)))
                      }
                      aria-label="Environment key"
                    />
                    <span className="shrink-0 text-zinc-600">=</span>
                    <input
                      className="input mono h-8 min-w-0 flex-[1.6] px-2 text-xs"
                      placeholder="value"
                      value={row.value}
                      onChange={(e) =>
                        setEnvRows((rows) => rows.map((r, idx) => (idx === i ? { ...r, value: e.target.value } : r)))
                      }
                      aria-label="Environment value"
                    />
                    <IconButton
                      label="Remove variable"
                      icon={X}
                      tone="danger"
                      disabled={deploying}
                      onClick={() => setEnvRows((rows) => rows.filter((_, idx) => idx !== i))}
                    />
                  </div>
                  {row.description && (
                    <p className="mt-0.5 pl-1 text-[11px] text-zinc-500">{row.description}</p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Restart policy */}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Restart policy" htmlFor="deploy-restart">
            <select
              id="deploy-restart"
              className="input"
              value={restartPolicy}
              onChange={(e) => setRestartPolicy(e.target.value)}
              disabled={deploying}
            >
              <option value="unless-stopped">unless-stopped (recommended)</option>
              <option value="always">always</option>
              <option value="on-failure">on-failure</option>
              <option value="no">no</option>
            </select>
          </Field>
          <div className="flex items-end">
            <div className="flex h-9 w-full items-center justify-between gap-3 rounded-lg border border-white/[0.07] bg-white/[0.02] px-3">
              <span className="text-xs text-zinc-400">Auto-start with engine</span>
              <Toggle
                size="sm"
                checked={restartPolicy !== 'no'}
                onChange={(next) => setRestartPolicy(next ? 'unless-stopped' : 'no')}
                label="Auto-start with engine"
              />
            </div>
          </div>
        </div>

        {/* Compose preview */}
        <div>
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-medium text-zinc-300">Live compose.yaml preview</span>
            <CopyButton text={preview} label="Copy" size="xs" variant="secondary" />
          </div>
          <pre className="code-panel max-h-64 overflow-auto p-3.5">{preview}</pre>
        </div>

        {error && <Notice tone="rose">{error}</Notice>}
      </div>
    </Modal>
  );
}

