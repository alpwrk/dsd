import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { classNames } from '../lib/format';

export interface ChartSeries {
  name: string;
  color: string;
  values: (number | null)[];
}

interface LineChartProps {
  series: ChartSeries[];
  timestamps: number[];
  height?: number;
  yMin?: number;
  yMax?: number | 'auto';
  formatValue?: (v: number) => string;
  formatTick?: (v: number) => string;
  formatTime?: (ts: number) => string;
  emptyTitle?: string;
  emptyHint?: string;
  showLegend?: boolean;
}

function toDate(ts: number): Date {
  return new Date(ts >= 1e12 ? ts : ts * 1000);
}

function defaultFormatTime(ts: number): string {
  const d = toDate(ts);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

interface Aggregated {
  ts: number[];
  series: number[][];
}

function aggregate(timestamps: number[], series: (number | null)[][], maxPoints: number): Aggregated {
  const n = timestamps.length;
  if (n <= maxPoints) {
    return {
      ts: timestamps,
      series: series.map((vals) => vals.map((v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0))),
    };
  }
  const bucketSize = Math.ceil(n / maxPoints);
  const tsOut: number[] = [];
  const seriesOut: number[][] = series.map(() => []);
  for (let start = 0; start < n; start += bucketSize) {
    const end = Math.min(n, start + bucketSize);
    let tSum = 0;
    for (let i = start; i < end; i++) tSum += timestamps[i];
    tsOut.push(tSum / (end - start));
    for (let s = 0; s < series.length; s++) {
      let sum = 0;
      let count = 0;
      for (let i = start; i < end; i++) {
        const v = series[s][i];
        if (typeof v === 'number' && Number.isFinite(v)) {
          sum += v;
          count += 1;
        }
      }
      seriesOut[s].push(count > 0 ? sum / count : 0);
    }
  }
  return { ts: tsOut, series: seriesOut };
}

export function LineChart({
  series,
  timestamps,
  height = 220,
  yMin = 0,
  yMax = 'auto',
  formatValue = (v) => v.toFixed(1),
  formatTick,
  formatTime = defaultFormatTime,
  emptyTitle = 'No data yet',
  emptyHint = 'Metrics will appear here as they are collected.',
  showLegend = true,
}: LineChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const gradientId = useId();

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const update = () => setWidth(Math.max(240, Math.round(el.clientWidth)));
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const hasData = timestamps.length > 0 && series.some((s) => s.values.some((v) => v !== null && v !== undefined));

  const agg = useMemo(() => {
    return aggregate(
      timestamps,
      series.map((s) => s.values),
      320,
    );
  }, [timestamps, series]);

  const padLeft = 48;
  const padRight = 12;
  const padTop = 10;
  const padBottom = 22;
  const innerW = Math.max(10, width - padLeft - padRight);
  const innerH = Math.max(10, height - padTop - padBottom);

  let computedMax = yMax;
  if (computedMax === 'auto') {
    let max = 0;
    for (const s of agg.series) for (const v of s) if (v > max) max = v;
    if (max <= 0) max = 1;
    computedMax = max * 1.15;
  }
  const maxY = typeof computedMax === 'number' ? computedMax : 100;
  const minY = yMin;
  const range = Math.max(1e-9, maxY - minY);

  const xAt = (i: number) => {
    const n = agg.ts.length;
    if (n <= 1) return padLeft + innerW / 2;
    return padLeft + (i / (n - 1)) * innerW;
  };
  const yAt = (v: number) => {
    const clamped = Math.max(minY, Math.min(maxY, v));
    return padTop + innerH - ((clamped - minY) / range) * innerH;
  };

  const paths = agg.series.map((vals) => {
    return vals.map((v, i) => `${i === 0 ? 'M' : 'L'}${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`).join(' ');
  });
  const areaPaths = agg.series.map((vals, s) => {
    if (vals.length === 0) return '';
    const line = paths[s];
    const base = (padTop + innerH).toFixed(1);
    return `${line} L${xAt(vals.length - 1).toFixed(1)},${base} L${xAt(0).toFixed(1)},${base} Z`;
  });

  const tickCount = 4;
  const yTicks = Array.from({ length: tickCount + 1 }, (_, i) => minY + (range * i) / tickCount);
  const xTickIdx = useMemo(() => {
    const n = agg.ts.length;
    if (n === 0) return [];
    if (n === 1) return [0];
    const count = Math.min(5, n);
    const out: number[] = [];
    for (let i = 0; i < count; i++) out.push(Math.round((i / (count - 1)) * (n - 1)));
    return Array.from(new Set(out));
  }, [agg.ts.length]);

  const handleMove = (clientX: number) => {
    const el = containerRef.current;
    if (!el || agg.ts.length === 0) return;
    const rect = el.getBoundingClientRect();
    const x = clientX - rect.left - padLeft;
    const frac = Math.max(0, Math.min(1, x / innerW));
    const idx = Math.round(frac * (agg.ts.length - 1));
    setHoverIdx(idx);
  };

  return (
    <div>
      {showLegend && (
        <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1">
          {series.map((s) => (
            <div key={s.name} className="flex items-center gap-1.5 text-[11px] text-zinc-400">
              <span className="size-2 rounded-full" style={{ backgroundColor: s.color }} />
              {s.name}
            </div>
          ))}
        </div>
      )}
      <div ref={containerRef} className="relative w-full select-none" style={{ height }}>
        {!hasData ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center rounded-lg border border-dashed border-white/[0.07] bg-white/[0.01] px-4 text-center">
            <p className="text-xs font-medium text-zinc-400">{emptyTitle}</p>
            <p className="mt-1 text-[11px] text-zinc-600">{emptyHint}</p>
          </div>
        ) : (
          <>
            <svg
              width={width}
              height={height}
              className="overflow-visible"
              onMouseMove={(e) => handleMove(e.clientX)}
              onMouseLeave={() => setHoverIdx(null)}
              onTouchStart={(e) => {
                const t = e.touches[0];
                if (t) handleMove(t.clientX);
              }}
              onTouchMove={(e) => {
                const t = e.touches[0];
                if (t) handleMove(t.clientX);
              }}
            >
              <defs>
                {series.map((s, idx) => (
                  <linearGradient key={s.name} id={`${gradientId}-${idx}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={s.color} stopOpacity={0.22} />
                    <stop offset="100%" stopColor={s.color} stopOpacity={0} />
                  </linearGradient>
                ))}
              </defs>

              {yTicks.map((tick, i) => {
                const y = yAt(tick);
                return (
                  <g key={i}>
                    <line
                      x1={padLeft}
                      x2={width - padRight}
                      y1={y}
                      y2={y}
                      stroke="rgba(255,255,255,0.06)"
                      strokeDasharray={i === 0 ? undefined : '3 4'}
                    />
                    <text
                      x={padLeft - 8}
                      y={y + 3.5}
                      textAnchor="end"
                      fontSize={10}
                      fill="#71717a"
                      fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                    >
                      {(formatTick ?? formatValue)(tick)}
                    </text>
                  </g>
                );
              })}

              {xTickIdx.map((idx, i) => {
                const x = xAt(idx);
                const anchor = i === 0 ? 'start' : i === xTickIdx.length - 1 ? 'end' : 'middle';
                return (
                  <text
                    key={idx}
                    x={x}
                    y={height - 5}
                    textAnchor={anchor}
                    fontSize={10}
                    fill="#71717a"
                    fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                  >
                    {formatTime(agg.ts[idx])}
                  </text>
                );
              })}

              {areaPaths.map((d, idx) => (
                <path key={`area-${idx}`} d={d} fill={`url(#${gradientId}-${idx})`} />
              ))}
              {paths.map((d, idx) => (
                <path
                  key={`line-${idx}`}
                  d={d}
                  fill="none"
                  stroke={series[idx].color}
                  strokeWidth={1.8}
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              ))}

              {hoverIdx !== null && hoverIdx >= 0 && hoverIdx < agg.ts.length && (
                <g>
                  <line
                    x1={xAt(hoverIdx)}
                    x2={xAt(hoverIdx)}
                    y1={padTop}
                    y2={padTop + innerH}
                    stroke="rgba(255,255,255,0.25)"
                    strokeDasharray="3 3"
                  />
                  {agg.series.map((vals, idx) => (
                    <circle
                      key={idx}
                      cx={xAt(hoverIdx)}
                      cy={yAt(vals[hoverIdx] ?? 0)}
                      r={3.5}
                      fill="#0d1016"
                      stroke={series[idx].color}
                      strokeWidth={2}
                    />
                  ))}
                </g>
              )}
            </svg>

            {hoverIdx !== null && hoverIdx >= 0 && hoverIdx < agg.ts.length && (
              <div
                className="pointer-events-none absolute top-2 z-10 min-w-[142px] rounded-lg border border-white/10 bg-[#0b0e13]/95 px-2.5 py-2 text-[11px] shadow-xl shadow-black/50 backdrop-blur"
                style={{
                  left: Math.min(Math.max(8, xAt(hoverIdx) - 70), Math.max(8, width - 150)),
                }}
              >
                <div className="mb-1 font-mono text-[10px] text-zinc-500">{toDate(agg.ts[hoverIdx]).toLocaleString()}</div>
                {series.map((s, idx) => (
                  <div key={s.name} className="flex items-center justify-between gap-4 py-0.5">
                    <span className="flex items-center gap-1.5 text-zinc-400">
                      <span className="size-1.5 rounded-full" style={{ backgroundColor: s.color }} />
                      {s.name}
                    </span>
                    <span className="font-mono tabular-nums text-zinc-100">
                      {formatValue(agg.series[idx][hoverIdx] ?? 0)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export function Sparkline({
  values,
  color = '#34d399',
  height = 34,
  className,
}: {
  values: number[];
  color?: string;
  height?: number;
  className?: string;
}) {
  const gradientId = useId();
  const clean = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (clean.length < 2) {
    return (
      <div
        className={classNames('flex items-center justify-center text-[10px] text-zinc-600', className)}
        style={{ height }}
      >
        collecting…
      </div>
    );
  }
  const max = Math.max(...clean, 1);
  const min = Math.min(...clean, 0);
  const range = Math.max(1e-9, max - min);
  const w = 200;
  const h = 40;
  const pts = clean.map((v, i) => {
    const x = (i / (clean.length - 1)) * w;
    const y = 2 + (1 - (v - min) / range) * (h - 4);
    return [x, y] as const;
  });
  const line = pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const area = `${line} L${w},${h} L0,${h} Z`;
  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      style={{ height }}
      className={classNames('w-full overflow-visible', className)}
      aria-hidden
    >
      <defs>
        <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity={0.28} />
          <stop offset="100%" stopColor={color} stopOpacity={0} />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#${gradientId})`} />
      <path
        d={line}
        fill="none"
        stroke={color}
        strokeWidth={1.6}
        vectorEffect="non-scaling-stroke"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function Meter({
  value,
  max = 100,
  color = 'emerald',
  className,
}: {
  value: number;
  max?: number;
  color?: 'emerald' | 'cyan' | 'amber' | 'rose' | 'violet' | 'sky';
  className?: string;
}) {
  const pct = Math.max(0, Math.min(100, max > 0 ? (value / max) * 100 : 0));
  const colors: Record<string, string> = {
    emerald: 'bg-emerald-400',
    cyan: 'bg-cyan-400',
    amber: 'bg-amber-400',
    rose: 'bg-rose-400',
    violet: 'bg-violet-400',
    sky: 'bg-sky-400',
  };
  return (
    <div className={classNames('h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07]', className)}>
      <div
        className={classNames('h-full rounded-full transition-[width] duration-500 ease-out', colors[color])}
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}
