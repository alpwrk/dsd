import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Container,
  Download,
  Globe,
  RefreshCw,
  Rocket,
  Search,
  ShieldCheck,
  Star,
  Store,
  Zap,
} from 'lucide-react';
import { api, getErrorMessage } from '../lib/api';
import { classNames, formatCompact, sanitizeName } from '../lib/format';
import type { CatalogApp, HubSearchResult } from '../types';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  EngineBadge,
  IconButton,
  Notice,
  PageHeader,
  Skeleton,
  Spinner,
  Tabs,
} from '../components/ui';
import { DeployWizard, type DeploySeed } from '../components/DeployWizard';
import { TagPicker } from '../components/TagPicker';

type StoreTab = 'catalog' | 'search';

const POPULAR_SEARCHES = ['nginx', 'postgres', 'redis', 'grafana', 'prometheus', 'traefik', 'homeassistant', 'immich'];

export function AppStorePage() {
  const [tab, setTab] = useState<StoreTab>('catalog');
  const [deploySeed, setDeploySeed] = useState<{ key: number; seed: DeploySeed } | null>(null);
  const [defaultEngine, setDefaultEngine] = useState<'podman' | 'docker'>('podman');

  useEffect(() => {
    api<{ runtimes: { available: boolean; engine: 'docker' | 'podman' }[] }>('/api/runtimes')
      .then((res) => {
        const available = (res.runtimes ?? []).filter((r) => r.available);
        const preferred =
          available.find((r) => r.engine === 'podman')?.engine ?? available[0]?.engine ?? 'podman';
        setDefaultEngine(preferred);
      })
      .catch(() => {
        /* engine defaults still work */
      });
  }, []);

  const openDeploy = (seed: DeploySeed) => {
    setDeploySeed((prev) => ({
      key: (prev?.key ?? 0) + 1,
      seed: { ...seed, engine: seed.engine ?? defaultEngine },
    }));
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="App Store"
        description="Curated homelab templates and live Docker Hub search — deployed to Docker or Podman through a guided wizard."
        icon={Store}
        actions={
          <Tabs<StoreTab>
            tabs={[
              { id: 'catalog', label: 'Featured Catalog', icon: Store },
              { id: 'search', label: 'Docker Hub Search', icon: Globe },
            ]}
            active={tab}
            onChange={setTab}
          />
        }
      />

      {tab === 'catalog' ? (
        <CatalogTab onInstall={openDeploy} defaultEngine={defaultEngine} />
      ) : (
        <SearchTab onDeploy={openDeploy} />
      )}

      {deploySeed && (
        <DeployWizard
          key={deploySeed.key}
          seed={deploySeed.seed}
          onClose={() => setDeploySeed(null)}
          onDeployed={() => {
            /* containers refresh when visiting Containers view */
          }}
        />
      )}

    </div>
  );
}

/* ================================================================== */
/* Catalog tab                                                         */
/* ================================================================== */

function CatalogTab({
  onInstall,
  defaultEngine,
}: {
  onInstall: (seed: DeploySeed) => void;
  defaultEngine: 'podman' | 'docker';
}) {
  const [apps, setApps] = useState<CatalogApp[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('All');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api<{ apps: CatalogApp[] }>('/api/appstore/catalog');
      setApps(res.apps ?? []);
      setError(null);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const a of apps ?? []) if (a.category) set.add(a.category);
    return Array.from(set).sort();
  }, [apps]);

  const activeCategory = categories.includes(category) ? category : 'All';

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (apps ?? []).filter((a) => {
      if (activeCategory !== 'All' && a.category !== activeCategory) return false;
      if (q) {
        const hay = [a.name, a.tagline, a.category, a.image, a.id, ...(a.env ?? []).map((e) => e.key)]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [apps, activeCategory, query]);

  return (
    <div className="space-y-4">
      <Card className="flex flex-col gap-3 p-3.5 lg:flex-row lg:items-center">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-zinc-500" />
          <input
            className="input h-9 pl-9 text-sm"
            placeholder="Search curated apps…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="Search featured apps"
          />
        </div>
        <div className="flex flex-wrap gap-1.5">
          {['All', ...categories].map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategory(cat)}
              className={classNames(
                'rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                activeCategory === cat
                  ? 'border-emerald-500/35 bg-emerald-500/12 text-emerald-200'
                  : 'border-white/10 bg-white/[0.02] text-zinc-400 hover:border-white/20 hover:text-zinc-200',
              )}
            >
              {cat}
            </button>
          ))}
        </div>
        <IconButton label="Reload catalog" icon={RefreshCw} loading={loading && !apps} onClick={() => void load()} />
      </Card>

      {error && !apps && (
        <Notice
          tone="rose"
          action={
            <Button size="sm" variant="secondary" icon={RefreshCw} onClick={() => void load()}>
              Retry
            </Button>
          }
        >
          Could not load the app catalog: {error}
        </Notice>
      )}

      {loading && !apps ? (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-[236px] rounded-2xl" />
          ))}
        </div>
      ) : !apps || apps.length === 0 ? (
        <EmptyState
          icon={Store}
          title="No catalog apps available"
          description="The featured catalog is empty. Try the Docker Hub Search tab to find and deploy any image."
        />
      ) : filtered.length === 0 ? (
        <EmptyState
          icon={Search}
          title="No apps match your search"
          description="Try another category or clear the search query."
          action={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setQuery('');
                setCategory('All');
              }}
            >
              Reset filters
            </Button>
          }
        />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {filtered.map((app) => (
            <Card key={app.id} className="card-hover flex flex-col p-5">
              <div className="flex items-start gap-3.5">
                <AppIcon icon={app.icon} name={app.name} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h3 className="truncate text-base font-semibold text-white">{app.name}</h3>
                    <Badge tone="zinc">{app.category || 'App'}</Badge>
                  </div>
                  <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-zinc-400">{app.tagline}</p>
                </div>
              </div>

              <div className="mt-4 space-y-2 rounded-lg border border-white/[0.06] bg-black/25 px-3 py-2.5 text-[11px]">
                <p className="truncate font-mono text-zinc-300" title={`${app.image}:${app.tag}`}>
                  {app.image}:{app.tag}
                </p>
                <div className="flex flex-wrap items-center gap-1.5">
                  <EngineBadge engine={app.recommended_engine || defaultEngine} />
                  {(app.ports ?? []).slice(0, 3).map((p) => (
                    <span
                      key={`${p.host}-${p.container}-${p.proto}`}
                      className="rounded border border-white/10 bg-white/[0.03] px-1.5 py-0.5 font-mono text-[10px] text-zinc-400"
                    >
                      {p.host}→{p.container}/{p.proto}
                    </span>
                  ))}
                  {(app.ports ?? []).length > 3 && (
                    <span className="text-[10px] text-zinc-600">+{(app.ports ?? []).length - 3}</span>
                  )}
                </div>
              </div>

              <div className="mt-auto flex items-center justify-between gap-2 pt-4">
                <span className="text-[11px] text-zinc-500">
                  {(app.volumes ?? []).length} volume{(app.volumes ?? []).length === 1 ? '' : 's'} ·{' '}
                  {(app.env ?? []).length} env
                </span>
                <Button
                  variant="primary"
                  size="sm"
                  icon={Download}
                  onClick={() =>
                    onInstall({
                      name: app.name,
                      image: app.image,
                      tag: app.tag,
                      engine: app.recommended_engine || defaultEngine,
                      ports: app.ports ?? [],
                      volumes: app.volumes ?? [],
                      env: app.env ?? [],
                      description: app.tagline,
                    })
                  }
                >
                  Install
                </Button>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}

function AppIcon({ icon, name }: { icon: string; name: string }) {
  const [imgFailed, setImgFailed] = useState(false);
  const trimmed = (icon ?? '').trim();
  const isUrl = /^https?:\/\//i.test(trimmed);
  const label = name.trim().slice(0, 1).toUpperCase() || 'A';
  return (
    <div className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-2xl border border-white/10 bg-gradient-to-br from-white/[0.09] to-white/[0.02] font-semibold text-zinc-200 shadow-inner">
      {isUrl && !imgFailed ? (
        <img
          src={trimmed}
          alt=""
          className="size-full object-cover"
          onError={() => setImgFailed(true)}
        />
      ) : trimmed && !isUrl && trimmed.length <= 4 ? (
        <span className="text-2xl leading-none">{trimmed}</span>
      ) : (
        <span className="text-lg text-emerald-200">{label}</span>
      )}
    </div>
  );
}

/* ================================================================== */
/* Docker Hub search tab                                               */
/* ================================================================== */

function SearchTab({ onDeploy }: { onDeploy: (seed: DeploySeed) => void }) {
  const [input, setInput] = useState('');
  const [submitted, setSubmitted] = useState('');
  const [page, setPage] = useState(1);
  const [results, setResults] = useState<HubSearchResult[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tagSelections, setTagSelections] = useState<Record<string, string>>({});

  const runSearch = useCallback(async (q: string, p: number) => {
    setLoading(true);
    setError(null);
    try {
      const res = await api<{ results: HubSearchResult[] }>(
        `/api/appstore/search?q=${encodeURIComponent(q)}&page=${p}`,
      );
      setResults(res.results ?? []);
    } catch (err) {
      setError(getErrorMessage(err));
      setResults(null);
    } finally {
      setLoading(false);
    }
  }, []);

  const search = (q: string, p = 1) => {
    const clean = q.trim();
    if (!clean) return;
    setSubmitted(clean);
    setInput(clean);
    setPage(p);
    void runSearch(clean, p);
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    search(input, 1);
  };

  const goPage = (next: number) => {
    if (!submitted || next < 1) return;
    setPage(next);
    void runSearch(submitted, next);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <div className="space-y-4">
      <Card className="p-4">
        <form onSubmit={onSubmit} className="flex flex-col gap-2.5 sm:flex-row">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-zinc-500" />
            <input
              className="input h-10 pl-9 text-sm"
              placeholder="Search Docker Hub, e.g. nginx, postgres, homeassistant…"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              aria-label="Search Docker Hub"
            />
          </div>
          <Button type="submit" variant="primary" icon={Search} loading={loading} className="h-10">
            Search Docker Hub
          </Button>
        </form>
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-[11px] text-zinc-500">Popular:</span>
          {POPULAR_SEARCHES.map((term) => (
            <button
              key={term}
              type="button"
              onClick={() => search(term, 1)}
              className="rounded-full border border-white/10 bg-white/[0.02] px-2.5 py-0.5 font-mono text-[11px] text-zinc-400 transition-colors hover:border-emerald-500/30 hover:bg-emerald-500/10 hover:text-emerald-200"
            >
              {term}
            </button>
          ))}
        </div>
      </Card>

      {error && (
        <Notice
          tone="rose"
          action={
            submitted ? (
              <Button size="sm" variant="secondary" icon={RefreshCw} onClick={() => void runSearch(submitted, page)}>
                Retry
              </Button>
            ) : undefined
          }
        >
          Docker Hub search failed: {error}
        </Notice>
      )}

      {loading && !results ? (
        <div className="space-y-3">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-[118px] rounded-2xl" />
          ))}
        </div>
      ) : !submitted ? (
        <EmptyState
          icon={Globe}
          title="Search millions of images on Docker Hub"
          description="Find any public image, check its stars and pull count, pick a live tag, and deploy it to Docker or Podman with a guided wizard."
        />
      ) : results && results.length === 0 ? (
        <EmptyState
          icon={Search}
          title={`No results for "${submitted}"`}
          description="Check the spelling or try a broader search term."
        />
      ) : results ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-zinc-500">
            <span>
              Results for <span className="font-mono text-zinc-300">{submitted}</span>
            </span>
            <span className="flex items-center gap-2">
              {loading && <Spinner className="size-3.5" />}
              <span className="font-mono">Page {page}</span>
            </span>
          </div>

          <div className="space-y-3">
            {results.map((r) => {
              const tag = tagSelections[r.name] ?? 'latest';
              return (
                <Card key={r.name} className="card-hover p-4 sm:p-5">
                  <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="truncate font-mono text-sm font-semibold text-white">{r.name}</h3>
                        {r.is_official && (
                          <Badge tone="emerald">
                            <ShieldCheck className="size-3" />
                            Official
                          </Badge>
                        )}
                        {r.is_automated && (
                          <Badge tone="cyan">
                            <Zap className="size-3" />
                            Automated
                          </Badge>
                        )}
                      </div>
                      <p className="mt-1.5 line-clamp-2 max-w-3xl text-xs leading-relaxed text-zinc-400">
                        {r.description || 'No description provided.'}
                      </p>
                      <div className="mt-2.5 flex flex-wrap items-center gap-4 text-[11px] text-zinc-500">
                        <span className="inline-flex items-center gap-1.5">
                          <Star className="size-3.5 text-amber-400" />
                          <span className="font-mono text-zinc-300 tnum">{formatCompact(r.star_count)}</span>
                          stars
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                          <Download className="size-3.5 text-cyan-400" />
                          <span className="font-mono text-zinc-300 tnum">{formatCompact(r.pull_count)}</span>
                          pulls
                        </span>
                      </div>
                    </div>

                    <div className="flex w-full shrink-0 flex-col gap-2 sm:flex-row sm:items-end lg:w-[340px] lg:flex-col lg:items-stretch">
                      <div className="min-w-0 flex-1">
                        <label className="label">Image tag</label>
                        <TagPicker
                          key={`${r.name}`}
                          repo={r.name}
                          value={tag}
                          onChange={(next) => setTagSelections((prev) => ({ ...prev, [r.name]: next }))}
                          compact
                        />
                      </div>
                      <Button
                        variant="primary"
                        icon={Rocket}
                        className="sm:w-auto lg:w-full"
                        onClick={() =>
                          onDeploy({
                            name: sanitizeName(r.name.split('/').pop() ?? r.name),
                            image: r.name,
                            tag,
                            description: r.description,
                          })
                        }
                      >
                        Deploy {r.name}:{tag}
                      </Button>
                    </div>
                  </div>
                </Card>
              );
            })}
          </div>

          <div className="flex items-center justify-between gap-2 pt-1">
            <Button
              variant="secondary"
              size="sm"
              icon={ArrowLeft}
              disabled={page <= 1 || loading}
              onClick={() => goPage(page - 1)}
            >
              Previous
            </Button>
            <span className="font-mono text-xs text-zinc-500">Page {page}</span>
            <Button
              variant="secondary"
              size="sm"
              disabled={loading || (results?.length ?? 0) === 0}
              onClick={() => goPage(page + 1)}
            >
              Next
              <ArrowRight className="size-4" />
            </Button>
          </div>
        </>
      ) : null}

      <p className="flex items-center gap-1.5 px-1 text-[11px] text-zinc-600">
        <Container className="size-3.5" />
        Tips: official images use short names like <span className="font-mono text-zinc-500">nginx</span>. Tags are
        fetched live from Docker Hub.
      </p>
    </div>
  );
}
