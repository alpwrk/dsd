import { useState } from 'react';
import { Container, Search } from 'lucide-react';
import { containerStateLabel, isContainerRunning } from '../lib/container';
import { containerKey } from '../lib/fileSource';
import type { ContainerInfo } from '../types';
import { Button, EngineBadge, Modal, StatusDot } from './ui';

export function ContainerFilePicker({ containers, error, refresh, onSelect }: {
  containers: ContainerInfo[] | null;
  error: string | null;
  refresh: () => void;
  onSelect: (key: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const search = query.trim().toLowerCase();
  const matches = containers?.filter((c) =>
    [c.name, c.engine, c.runtime_id, c.id, c.owner, c.image].some((s) => s.toLowerCase().includes(search)),
  );
  return (
    <>
      <Button
        size="sm"
        icon={Container}
        className="ml-2 shrink-0"
        onClick={() => { setOpen(true); setQuery(''); refresh(); }}
      >
        Containers
      </Button>
      <Modal open={open} onClose={() => setOpen(false)} title="Browse container files" icon={Container}>
        <label className="flex items-center gap-2 rounded-lg border border-white/15 bg-black px-3 py-2">
          <Search className="size-4 text-zinc-400" />
          <input
            autoFocus
            aria-label="Search containers"
            placeholder="Search by name, ID, image or runtime"
            className="min-w-0 flex-1 bg-transparent text-sm outline-none"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <div className="mt-3 max-h-[50vh] overflow-y-auto text-sm">
          {error ? <p role="alert">{error}</p> : !matches ? 'Loading containers…' :
            !matches.length ? (search ? 'No matching containers' : 'No containers found') :
            matches.map((c) => {
              const key = containerKey(c.runtime_id, c.id);
              return (
                <button
                  type="button"
                  key={key}
                  className="flex w-full items-center gap-3 rounded-lg px-2 py-2.5 text-left hover:bg-white/[0.07]"
                  onClick={() => { onSelect(key); setOpen(false); }}
                >
                  <StatusDot status={isContainerRunning(c.state) ? 'up' : 'unknown'} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{c.name}</span>
                    <span className="block truncate text-xs text-zinc-400">{c.runtime_id} · {c.id.slice(0, 12)}</span>
                  </span>
                  <span className="text-xs text-zinc-400">{containerStateLabel(c.state)}</span>
                  <EngineBadge engine={c.engine} />
                </button>
              );
            })}
        </div>
      </Modal>
    </>
  );
}
