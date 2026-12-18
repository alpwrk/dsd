import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  BadgeCheck,
  BookOpen,
  Box,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  RefreshCw,
  Rocket,
  Search,
  ShieldCheck,
  Star,
  X,
} from 'lucide-react';
import { api, getErrorMessage } from '../lib/api';
import { classNames, formatCompact, formatRelative, sanitizeName } from '../lib/format';
import type { HubRepoDetail, HubSearchResult } from '../types';
import {
  Badge,
  Button,
  Card,
  Drawer,
  EmptyState,
  Notice,
  PageHeader,
  Skeleton,
} from '../components/ui';
import { DockerIcon } from '../components/BrandIcons';
import { DeployWizard, type DeploySeed } from '../components/DeployWizard';

const HUB_CATEGORIES = [
  { id: 'All', label: 'All' },
  { id: 'Databases & Storage', label: 'Databases' },
  { id: 'Web servers', label: 'Web Servers' },
  { id: 'Monitoring & Observability', label: 'Monitoring' },
  { id: 'Networking', label: 'Networking' },
  { id: 'Security', label: 'Security' },
  { id: 'DevOps', label: 'DevOps' },
  { id: 'Messaging Services', label: 'Messaging' },
  { id: 'Analytics', label: 'Analytics' },
];

const QUICK_SEARCHES = [
  'jellyfin',
  'postgres',
  'nginx',
  'redis',
  'vaultwarden',
  'pihole',
  'grafana',
  'nextcloud',
  'caddy',
  'portainer',
  'syncthing',
  'uptime-kuma',
];

function RepoLogo({ logoUrl, name }: { logoUrl?: string | null; name: string }) {
  const [broken, setBroken] = useState(false);
  const short = name.split('/').pop() ?? name;
  const initials = short.replace(/[^a-zA-Z0-9]/g, '').slice(0, 2).toUpperCase() || 'DH';

  if (logoUrl && !broken) {
    return (
      <div className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-white/[0.08] bg-white/[0.95] p-1">
        <img
          src={logoUrl}
          alt={name}
          loading="lazy"
          className="size-full object-contain"
          onError={() => setBroken(true)}
        />
      </div>
    );
  }

  return (
    <div className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-white/[0.08] bg-[#141416] font-mono text-xs font-semibold text-neutral-300">
      {initials}
    </div>
  );
}

export function AppStorePage() {
  const navigate = useNavigate();

  const [queryInput, setQueryInput] = useState('');
  const [activeQuery, setActiveQuery] = useState('');
  const [category, setCategory] = useState('All');
  const [officialOnly, setOfficialOnly] = useState(false);
  const [verifiedOnly, setVerifiedOnly] = useState(false);
  const [page, setPage] = useState(1);

  const [results, setResults] = useState<HubSearchResult[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [deploySeed, setDeploySeed] = useState<DeploySeed | null>(null);
  const [inspectRepo, setInspectRepo] = useState<HubSearchResult | null>(null);
  const [repoDetail, setRepoDetail] = useState<HubRepoDetail | null>(null);
  const [repoLoading, setRepoLoading] = useState(false);
  const [repoError, setRepoError] = useState<string | null>(null);

  const pageSize = 24;

  const fetchHub = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (activeQuery.trim()) params.set('q', activeQuery.trim());
      params.set('page', String(page));
      params.set('size', String(pageSize));
      if (category !== 'All') params.set('category', category);
      if (officialOnly) params.set('official', 'true');
      if (verifiedOnly) params.set('verified', 'true');

      const res = await api<{
        total?: number;
        page?: number;
        results: HubSearchResult[];
      }>(`/api/appstore/search?${params.toString()}`);

      setResults(res.results ?? []);
      setTotal(res.total ?? res.results?.length ?? 0);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [activeQuery, category, officialOnly, verifiedOnly, page]);

  useEffect(() => {
    void fetchHub();
  }, [fetchHub]);

  // Debounce live typing search
  useEffect(() => {
    const timer = window.setTimeout(() => {
      if (queryInput.trim() !== activeQuery) {
        setPage(1);
        setActiveQuery(queryInput.trim());
      }
    }, 320);
    return () => window.clearTimeout(timer);
  }, [queryInput, activeQuery]);

  const openDetails = async (item: HubSearchResult) => {
    setInspectRepo(item);
    setRepoDetail(null);
    setRepoError(null);
    setRepoLoading(true);
    try {
      const detail = await api<HubRepoDetail>(`/api/appstore/repo?repo=${encodeURIComponent(item.name)}`);
      setRepoDetail(detail);
    } catch (err) {
      setRepoError(getErrorMessage(err));
    } finally {
      setRepoLoading(false);
    }
  };

  const openInstall = (item: HubSearchResult) => {
    const shortName = item.name.split('/').pop() ?? item.name;
    setDeploySeed({
      name: sanitizeName(shortName) || 'service',
      image: item.name,
      tag: 'latest',
      description: item.description,
    });
  };

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div className="space-y-5">
      <PageHeader
        title="Docker Hub"
        icon={DockerIcon}
        description="Search and browse live images directly from Docker Hub — fetch icons, tags, and README docs, then deploy to Docker or Podman."
        actions={
          <Button variant="secondary" size="sm" icon={RefreshCw} loading={loading} onClick={() => void fetchHub()}>
            Refresh
          </Button>
        }
      />

      {/* Search & Filters */}
      <Card className="space-y-3 p-4">
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-neutral-500" />
            <input
              type="text"
              value={queryInput}
              onChange={(e) => setQueryInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  setPage(1);
                  setActiveQuery(queryInput.trim());
                }
              }}
              placeholder="Search Docker Hub (e.g. jellyfin, postgres, nginx, vaultwarden, immich)..."
              className="input pl-9 pr-8"
            />
            {queryInput && (
              <button
                type="button"
                onClick={() => {
                  setQueryInput('');
                  setActiveQuery('');
                  setPage(1);
                }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-neutral-500 hover:text-neutral-200"
                aria-label="Clear search"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setOfficialOnly((v) => !v);
                setPage(1);
              }}
              className={classNames(
                'inline-flex h-8 items-center gap-1.5 rounded-[var(--control-radius)] border px-2.5 text-xs font-medium transition-colors',
                officialOnly
                  ? 'border-[#5b72f5]/50 bg-[#5b72f5]/15 text-[#f1f3f7]'
                  : 'border-white/[0.08] bg-white/[0.02] text-neutral-400 hover:bg-white/[0.05] hover:text-neutral-200',
              )}
            >
              <ShieldCheck className="size-3.5" />
              Official
            </button>
            <button
              type="button"
              onClick={() => {
                setVerifiedOnly((v) => !v);
                setPage(1);
              }}
              className={classNames(
                'inline-flex h-8 items-center gap-1.5 rounded-[var(--control-radius)] border px-2.5 text-xs font-medium transition-colors',
                verifiedOnly
                  ? 'border-[#5b72f5]/50 bg-[#5b72f5]/15 text-[#f1f3f7]'
                  : 'border-white/[0.08] bg-white/[0.02] text-neutral-400 hover:bg-white/[0.05] hover:text-neutral-200',
              )}
            >
              <BadgeCheck className="size-3.5" />
              Verified
            </button>
          </div>
        </div>

        {/* Categories */}
        <div className="flex flex-wrap items-center gap-1.5">
          {HUB_CATEGORIES.map((cat) => (
            <button
              key={cat.id}
              type="button"
              onClick={() => {
                setCategory(cat.id);
                setPage(1);
              }}
              className={classNames(
                'rounded-md border px-2.5 py-1 text-xs font-medium transition-colors',
                category === cat.id
                  ? 'border-white/[0.16] bg-[#191a1d] text-[#f1f3f7]'
                  : 'border-transparent bg-white/[0.025] text-neutral-400 hover:bg-white/[0.05] hover:text-neutral-200',
              )}
            >
              {cat.label}
            </button>
          ))}
        </div>

        {/* Quick popular searches */}
        <div className="flex flex-wrap items-center gap-1.5 border-t border-white/[0.06] pt-2.5">
          <span className="text-[11px] text-neutral-500">Quick search:</span>
          {QUICK_SEARCHES.map((term) => (
            <button
              key={term}
              type="button"
              onClick={() => {
                setQueryInput(term);
                setActiveQuery(term);
                setCategory('All');
                setPage(1);
              }}
              className={classNames(
                'rounded px-2 py-0.5 font-mono text-[11px] transition-colors',
                activeQuery === term
                  ? 'bg-[#5b72f5]/20 text-blue-300'
                  : 'bg-white/[0.03] text-neutral-400 hover:bg-white/[0.07] hover:text-neutral-200',
              )}
            >
              {term}
            </button>
          ))}
        </div>
      </Card>

      {error && (
        <Notice tone="rose">
          Could not reach Docker Hub: {error}
        </Notice>
      )}

      {/* Results meta bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-neutral-400">
        <span>
          {loading
            ? 'Querying Docker Hub...'
            : activeQuery
              ? `${total.toLocaleString()} results for "${activeQuery}"`
              : `${total.toLocaleString()} Linux images on Docker Hub`}
        </span>
        {total > pageSize && (
          <div className="flex items-center gap-1.5">
            <Button
              variant="secondary"
              size="xs"
              icon={ChevronLeft}
              disabled={page <= 1 || loading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              Prev
            </Button>
            <span className="mono px-2 text-[11px] text-neutral-400">
              Page {page} / {Math.min(totalPages, 100)}
            </span>
            <Button
              variant="secondary"
              size="xs"
              disabled={page >= Math.min(totalPages, 100) || loading}
              onClick={() => setPage((p) => p + 1)}
            >
              Next
              <ChevronRight className="size-3.5" />
            </Button>
          </div>
        )}
      </div>

      {/* Results Grid */}
      {loading && results.length === 0 ? (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 9 }).map((_, idx) => (
            <Card key={idx} className="space-y-3 p-4">
              <div className="flex items-center gap-3">
                <Skeleton className="size-10 rounded-lg" />
                <div className="flex-1 space-y-1.5">
                  <Skeleton className="h-4 w-32" />
                  <Skeleton className="h-3 w-20" />
                </div>
              </div>
              <Skeleton className="h-8 w-full" />
              <div className="flex justify-between pt-1">
                <Skeleton className="h-4 w-24" />
                <Skeleton className="h-7 w-20" />
              </div>
            </Card>
          ))}
        </div>
      ) : results.length === 0 ? (
        <EmptyState
          icon={Box}
          title="No images found on Docker Hub"
          description="Try a broader search term or clear the Official / Verified / Category filters."
          action={
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setQueryInput('');
                setActiveQuery('');
                setCategory('All');
                setOfficialOnly(false);
                setVerifiedOnly(false);
                setPage(1);
              }}
            >
              Reset Filters
            </Button>
          }
        />
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {results.map((item) => (
            <Card key={item.name} className="card-hover flex flex-col p-4">
              <div className="flex items-start gap-3">
                <RepoLogo logoUrl={item.logo_url} name={item.name} />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <h3 className="truncate font-mono text-[13px] font-semibold text-[#f1f3f7]" title={item.name}>
                      {item.name}
                    </h3>
                  </div>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    {item.is_official && <Badge tone="cyan">Official</Badge>}
                    {!item.is_official && item.is_verified && <Badge tone="zinc">Verified</Badge>}
                    {!item.is_official && !item.is_verified && item.is_open_source && (
                      <Badge tone="zinc">Open Source</Badge>
                    )}
                    {item.categories?.[0] && (
                      <span className="truncate text-[11px] text-neutral-500">{item.categories[0]}</span>
                    )}
                  </div>
                </div>
              </div>

              <p className="mt-3 line-clamp-2 min-h-[2.25rem] text-xs leading-relaxed text-neutral-400">
                {item.description || 'No description provided on Docker Hub.'}
              </p>

              {/* Metadata */}
              <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-neutral-500">
                <span className="inline-flex items-center gap-1">
                  <Download className="size-3" />
                  {item.pull_count_label || formatCompact(item.pull_count)}
                </span>
                <span className="inline-flex items-center gap-1">
                  <Star className="size-3" />
                  {formatCompact(item.star_count)}
                </span>
                {item.architectures && item.architectures.length > 0 && (
                  <span className="truncate text-neutral-500">
                    {item.architectures.slice(0, 3).join(', ')}
                  </span>
                )}
              </div>

              <div className="mt-auto flex items-center justify-between gap-2 border-t border-white/[0.06] pt-3 mt-3">
                <Button variant="ghost" size="xs" icon={BookOpen} onClick={() => void openDetails(item)}>
                  Details
                </Button>
                <Button variant="primary" size="xs" icon={Rocket} onClick={() => openInstall(item)}>
                  Install
                </Button>
              </div>
            </Card>
          ))}
        </div>
      )}

      {/* Repository Details Drawer */}
      <Drawer
        open={Boolean(inspectRepo)}
        onClose={() => setInspectRepo(null)}
        title={inspectRepo?.name ?? 'Repository'}
        subtitle={inspectRepo?.publisher ? `Published by ${inspectRepo.publisher}` : 'Docker Hub repository'}
        icon={BookOpen}
        headerExtra={
          inspectRepo && (
            <Button
              variant="primary"
              size="xs"
              icon={Rocket}
              onClick={() => {
                const target = inspectRepo;
                setInspectRepo(null);
                openInstall(target);
              }}
            >
              Install
            </Button>
          )
        }
      >
        {inspectRepo && (
          <div className="space-y-4 p-5">
            <div className="flex items-start gap-3">
              <RepoLogo logoUrl={inspectRepo.logo_url} name={inspectRepo.name} />
              <div className="min-w-0 flex-1">
                <p className="text-xs leading-relaxed text-neutral-300">
                  {repoDetail?.description || inspectRepo.description || 'No summary available.'}
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-3 font-mono text-[11px] text-neutral-400">
                  <span>Pulls: {inspectRepo.pull_count_label || formatCompact(repoDetail?.pull_count ?? inspectRepo.pull_count)}</span>
                  <span>Stars: {formatCompact(repoDetail?.star_count ?? inspectRepo.star_count)}</span>
                  {repoDetail?.last_updated && <span>Updated {formatRelative(repoDetail.last_updated)}</span>}
                </div>
              </div>
            </div>

            {repoDetail?.hub_url && (
              <a
                href={repoDetail.hub_url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 text-xs text-blue-400 hover:underline"
              >
                Open on Docker Hub
                <ExternalLink className="size-3" />
              </a>
            )}

            <div className="divider" />

            <div>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wider text-neutral-400">
                Docker Hub README
              </h3>
              {repoLoading ? (
                <div className="space-y-2">
                  <Skeleton className="h-4 w-3/4" />
                  <Skeleton className="h-4 w-full" />
                  <Skeleton className="h-4 w-5/6" />
                </div>
              ) : repoError ? (
                <Notice tone="amber">{repoError}</Notice>
              ) : repoDetail?.full_description ? (
                <pre className="code-panel max-h-[60vh] overflow-auto whitespace-pre-wrap p-3.5 text-[11px] leading-relaxed text-neutral-300">
                  {repoDetail.full_description}
                </pre>
              ) : (
                <p className="text-xs text-neutral-500">No full README available on Docker Hub for this image.</p>
              )}
            </div>
          </div>
        )}
      </Drawer>

      {/* Guided Docker / Podman Deploy Wizard */}
      {deploySeed && (
        <DeployWizard
          seed={deploySeed}
          onClose={() => setDeploySeed(null)}
          onDeployed={() => {
            setDeploySeed(null);
            navigate('/containers');
          }}
        />
      )}
    </div>
  );
}
