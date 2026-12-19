import { useEffect, useMemo, useRef, useState } from 'react';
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
  showLegend = true,
}: LineChartProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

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

  const padLeft = formatTick ? 60 : 52;
  const padRight = 16;
  const padTop = 12;
  const padBottom = 24;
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
    const maxTicks = Math.max(2, Math.min(5, Math.floor(innerW / 92)));
    const count = Math.min(maxTicks, n);
    const out: number[] = [];
    for (let i = 0; i < count; i++) out.push(Math.round((i / (count - 1)) * (n - 1)));
    return Array.from(new Set(out));
  }, [agg.ts.length, innerW]);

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
        <div className="mb-3 flex flex-wrap items-center gap-x-4 gap-y-1">
          {series.map((s) => (
            <div key={s.name} className="flex items-center gap-2 text-xs text-[#b3b3b3]">
              <span className="size-1.5 rounded-full" style={{ backgroundColor: s.color }} />
              {s.name}
            </div>
          ))}
        </div>
      )}
      <div ref={containerRef} className="relative w-full select-none" style={{ height }}>
        {!hasData ? (
          <div className="absolute inset-0 flex items-center justify-center rounded-lg border border-dashed border-white/[0.07] bg-white/[0.01] px-4 text-center">
            <p className="text-xs font-medium text-[#b3b3b3]">{emptyTitle}</p>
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
              {yTicks.map((tick, i) => {
                const y = yAt(tick);
                return (
                  <g key={i}>
                    <line
                      x1={padLeft}
                      x2={width - padRight}
                      y1={y}
                      y2={y}
                      stroke="rgba(237,237,237,0.06)"
                      strokeDasharray={i === 0 ? undefined : '2 4'}
                    />
                    <text
                      x={padLeft - 8}
                      y={y + 4}
                      textAnchor="end"
                      fontSize={11}
                      fill="#8c8c8c"
                      fontFamily='"SF Mono", SFMono-Regular, ui-monospace, "JetBrains Mono", Menlo, Consolas, monospace'
                    >
                      {(formatTick ?? formatValue)(tick)}
                    </text>
                  </g>
                );
              })}

              {xTickIdx.map((idx, i) => {
                const x = xAt(idx);
                const anchor = i === 0 ? 'start' : i === xTickIdx.length - 1 ? 'end' : 'middle';
                const label = Number.isFinite(agg.ts[idx]) ? formatTime(agg.ts[idx]) : '';
                return (
                  <text
                    key={idx}
                    x={x}
                    y={height - 4}
                    textAnchor={anchor}
                    fontSize={11}
                    fill="#8c8c8c"
                    fontFamily='"SF Mono", SFMono-Regular, ui-monospace, "JetBrains Mono", Menlo, Consolas, monospace'
                  >
                    {label === 'Invalid Date' ? '' : label}
                  </text>
                );
              })}

              {areaPaths.map((d, idx) => (
                <path
                  key={`area-${idx}`}
                  d={d}
                  fill={series[idx].color}
                  fillOpacity={idx === 0 ? 0.08 : 0.03}
                />
              ))}
              {paths.map((d, idx) => (
                <path
                  key={`line-${idx}`}
                  d={d}
                  fill="none"
                  stroke={series[idx].color}
                  strokeWidth={idx === 0 ? 1.75 : 1.5}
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
                    stroke="rgba(237,237,237,0.2)"
                    strokeDasharray="3 3"
                  />
                  {agg.series.map((vals, idx) => (
                    <circle
                      key={idx}
                      cx={xAt(hoverIdx)}
                      cy={yAt(vals[hoverIdx] ?? 0)}
                      r={3.5}
                      fill="#111111"
                      stroke={series[idx].color}
                      strokeWidth={2}
                    />
                  ))}
                </g>
              )}
            </svg>

            {hoverIdx !== null && hoverIdx >= 0 && hoverIdx < agg.ts.length && (
              <div
                className="pointer-events-none absolute top-2 z-10 min-w-40 rounded-lg border border-white/[0.12] bg-[#1a1a1a] px-3 py-2 text-xs shadow-[0_8px_24px_rgba(0,0,0,0.4)]"
                style={{
                  left: Math.min(Math.max(8, xAt(hoverIdx) - 80), Math.max(8, width - 168)),
                }}
              >
                <div className="mono mb-1 text-[11px] text-[#8c8c8c]">{toDate(agg.ts[hoverIdx]).toLocaleString()}</div>
                {series.map((s, idx) => (
                  <div key={s.name} className="flex items-center justify-between gap-4 py-0.5">
                    <span className="flex items-center gap-2 text-[#b3b3b3]">
                      <span className="size-1.5 rounded-full" style={{ backgroundColor: s.color }} />
                      {s.name}
                    </span>
                    <span className="mono text-[#ffffff]">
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
    emerald: 'bg-[#2563eb]',
    cyan: 'bg-[#2563eb]',
    sky: 'bg-[#2563eb]',
    violet: 'bg-[#2563eb]',
    amber: 'bg-[#e0a542]',
    rose: 'bg-[#e5484d]',
  };
  return (
    <div className={classNames('h-1 w-full overflow-hidden rounded-full bg-white/[0.08]', className)}>
      <div
        className={classNames('h-full w-full origin-left rounded-full transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]', colors[color])}
        style={{ transform: `scaleX(${pct / 100})` }}
      />
    </div>
  );
}
