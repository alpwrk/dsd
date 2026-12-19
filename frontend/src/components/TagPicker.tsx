import { useCallback, useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { api, getErrorMessage } from '../lib/api';
import { formatBytes, formatRelative } from '../lib/format';
import type { HubTag } from '../types';
import { IconButton, Spinner } from './ui';

/** Docker Hub requires the `library/` namespace for official single-name images. */
export function hubRepoForTags(repo: string): string {
  const clean = repo.trim().replace(/^docker\.io\//, '');
  if (!clean) return clean;
  if (!clean.includes('/')) return `library/${clean}`;
  return clean;
}

export function TagPicker({
  repo,
  value,
  onChange,
  id,
  compact = false,
}: {
  repo: string;
  value: string;
  onChange: (tag: string) => void;
  id?: string;
  compact?: boolean;
}) {
  const [tags, setTags] = useState<HubTag[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!repo.trim()) {
      setTags([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await api<{ tags: HubTag[] }>(
        `/api/appstore/tags?repo=${encodeURIComponent(hubRepoForTags(repo))}`,
      );
      const list = Array.isArray(res.tags) ? res.tags : [];
      setTags(list);
    } catch (err) {
      setTags(null);
      setError(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [repo]);

  useEffect(() => {
    setTags(null);
    setError(null);
    void load();
  }, [load]);

  if (loading) {
    return (
      <div className="flex h-8 items-center gap-2 rounded-lg border border-white/[0.12] bg-[#000000] px-3 text-xs text-[#8c8c8c]">
        <Spinner className="size-3.5" />
        Loading tags…
      </div>
    );
  }

  if (error || !tags) {
    return (
      <div className={compact ? 'flex items-center gap-1.5' : 'space-y-1.5'}>
        <div className="flex items-center gap-1.5">
          <input
            id={id}
            className="input mono h-8 min-w-0 flex-1"
            value={value}
            onChange={(e) => onChange(e.target.value.trim())}
            placeholder="latest"
            aria-label="Image tag"
          />
          <IconButton label="Retry loading tags" icon={RefreshCw} onClick={() => void load()} tone="default" />
        </div>
        {!compact && (
          <p className="text-[11px] text-amber-300/80">
            Tag list unavailable ({error ?? 'unknown error'}) — using manual tag entry.
          </p>
        )}
      </div>
    );
  }

  const hasCurrent = tags.some((t) => t.name === value);
  return (
    <select
      id={id}
      className="input mono h-8"
      value={value}
      onChange={(e) => onChange(e.target.value)}
      aria-label="Image tag"
    >
      {!hasCurrent && value && <option value={value}>{value}</option>}
      {tags.length === 0 && <option value="latest">latest</option>}
      {tags.map((t) => (
        <option key={t.name} value={t.name}>
          {t.name}
          {t.last_updated ? ` · ${formatRelative(t.last_updated)}` : ''}
          {t.full_size ? ` · ${formatBytes(t.full_size)}` : ''}
        </option>
      ))}
    </select>
  );
}
