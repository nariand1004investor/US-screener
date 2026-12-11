"use client";

import { useId, useMemo, useState } from "react";
import type { PriceHistoryTuple } from "@/types/screener";

export interface MonthlyPricePoint {
  index: number;
  ym: string;
  label: string;
  price: number | null;
}

export interface ValidPricePoint {
  index: number;
  ym: string;
  label: string;
  price: number;
}

export interface PriceHistorySummary {
  points: MonthlyPricePoint[];
  validPoints: ValidPricePoint[];
  startYm: string;
  endYm: string;
  startLabel: string;
  endLabel: string;
  elapsedMonths: number;
  startPrice: number;
  endPrice: number;
  minPoint: ValidPricePoint;
  maxPoint: ValidPricePoint;
  totalReturnPct: number;
  cagrPct: number | null;
}

function ymToIndex(ym: string): number | null {
  const match = /^(\d{4})-(\d{2})$/.exec(ym.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  if (!Number.isFinite(year) || month < 1 || month > 12) return null;
  return year * 12 + (month - 1);
}

function indexToYm(idx: number): { ym: string; label: string } {
  const year = Math.floor(idx / 12);
  const month = (idx % 12) + 1;
  const mm = String(month).padStart(2, "0");
  return { ym: `${year}-${mm}`, label: `${year}.${mm}` };
}

export function formatChartPrice(value: number): string {
  if (!Number.isFinite(value)) return "-";
  const abs = Math.abs(value);
  const decimals = abs < 1 ? 4 : abs >= 1000 ? 0 : 2;
  return `$${new Intl.NumberFormat("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(value)}`;
}

export function formatDetailedPrice(value: number): string {
  if (!Number.isFinite(value)) return "-";
  const abs = Math.abs(value);
  const decimals = abs < 1 ? 4 : 2;
  return `$${new Intl.NumberFormat("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(value)}`;
}

export function summarizePriceHistory(
  tuple?: PriceHistoryTuple | null
): PriceHistorySummary | null {
  if (!tuple || !Array.isArray(tuple) || tuple.length !== 2) return null;
  const [rawStartYm, rawValues] = tuple;
  if (typeof rawStartYm !== "string" || !Array.isArray(rawValues) || rawValues.length === 0) {
    return null;
  }

  const startIdx = ymToIndex(rawStartYm);
  if (startIdx === null) return null;

  const points: MonthlyPricePoint[] = [];
  const validPoints: ValidPricePoint[] = [];

  for (let i = 0; i < rawValues.length; i += 1) {
    const raw = rawValues[i];
    const price =
      typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : null;
    const { ym, label } = indexToYm(startIdx + i);
    points.push({ index: i, ym, label, price });
    if (price !== null) {
      validPoints.push({ index: i, ym, label, price });
    }
  }

  if (validPoints.length < 2) return null;

  const first = validPoints[0];
  const last = validPoints[validPoints.length - 1];
  let minPoint = first;
  let maxPoint = first;
  for (const pt of validPoints) {
    if (pt.price < minPoint.price) minPoint = pt;
    if (pt.price > maxPoint.price) maxPoint = pt;
  }

  const elapsedMonths = last.index - first.index;
  const totalReturnPct = ((last.price - first.price) / first.price) * 100;
  const cagrPct =
    elapsedMonths >= 12
      ? (Math.pow(last.price / first.price, 12 / elapsedMonths) - 1) * 100
      : null;

  return {
    points,
    validPoints,
    startYm: first.ym,
    endYm: last.ym,
    startLabel: first.label,
    endLabel: last.label,
    elapsedMonths,
    startPrice: first.price,
    endPrice: last.price,
    minPoint,
    maxPoint,
    totalReturnPct,
    cagrPct,
  };
}

interface PriceHistoryChartProps {
  summary: PriceHistorySummary;
}

const CHART_WIDTH = 430;
const CHART_HEIGHT = 186;
const PAD = { top: 14, right: 58, bottom: 26, left: 6 };
const PLOT_WIDTH = CHART_WIDTH - PAD.left - PAD.right;
const PLOT_HEIGHT = CHART_HEIGHT - PAD.top - PAD.bottom;

export default function PriceHistoryChart({ summary }: PriceHistoryChartProps) {
  const rawGradientId = useId();
  const gradientId = `price-area-${rawGradientId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const isPositive = summary.totalReturnPct >= 0;
  const strokeColor = isPositive ? "#16a34a" : "#dc2626";
  const isSingleLineOnly = summary.validPoints.length < 2;

  const geometry = useMemo(() => {
    const { points, minPoint, maxPoint, startPrice } = summary;
    const n = points.length;
    const rawMin = minPoint.price;
    const rawMax = maxPoint.price;
    const span = rawMax - rawMin;
    const padVal = span > 0 ? span * 0.1 : Math.max(rawMax * 0.1, 0.01);
    const domainMin = Math.max(0, rawMin - padVal * 0.7);
    const domainMax = rawMax + padVal;
    const domainSpan = Math.max(domainMax - domainMin, 1e-6);

    const xForIndex = (idx: number) =>
      n <= 1 ? PAD.left + PLOT_WIDTH / 2 : PAD.left + (idx / (n - 1)) * PLOT_WIDTH;
    const yForPrice = (p: number) =>
      PAD.top + PLOT_HEIGHT - ((p - domainMin) / domainSpan) * PLOT_HEIGHT;

    const plotBottom = PAD.top + PLOT_HEIGHT;
    const lineSegments: string[] = [];
    const areaSegments: string[] = [];
    let currentLinePts: { x: number; y: number }[] = [];

    const flushSegment = () => {
      if (currentLinePts.length >= 2) {
        const lineD = currentLinePts
          .map((pt, i) => `${i === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`)
          .join(" ");
        lineSegments.push(lineD);
        const firstX = currentLinePts[0].x.toFixed(1);
        const lastX = currentLinePts[currentLinePts.length - 1].x.toFixed(1);
        areaSegments.push(`${lineD} L${lastX},${plotBottom.toFixed(1)} L${firstX},${plotBottom.toFixed(1)} Z`);
      }
      currentLinePts = [];
    };

    for (const pt of points) {
      if (pt.price === null) {
        flushSegment();
        continue;
      }
      currentLinePts.push({ x: xForIndex(pt.index), y: yForPrice(pt.price) });
    }
    flushSegment();

    const yTicks = [0, 0.33, 0.66, 1].map((t) => {
      const val = domainMin + t * domainSpan;
      return { val, y: yForPrice(val) };
    });

    // Pick evenly spaced January (or first/last) year ticks that never collide horizontally
    const xTicks: { x: number; label: string }[] = [];
    const candidateTicks: { x: number; label: string }[] = [];
    for (const pt of points) {
      if (pt.ym.endsWith("-01") || pt.index === 0 || pt.index === n - 1) {
        candidateTicks.push({ x: xForIndex(pt.index), label: pt.ym.slice(0, 4) });
      }
    }
    for (const cand of candidateTicks) {
      const lastAccepted = xTicks[xTicks.length - 1];
      if (!lastAccepted) {
        xTicks.push(cand);
      } else if (cand.label !== lastAccepted.label && cand.x - lastAccepted.x >= 44) {
        xTicks.push(cand);
      }
    }

    const validPlotted = summary.validPoints.map((vp) => ({
      ...vp,
      x: xForIndex(vp.index),
      y: yForPrice(vp.price),
    }));

    return {
      lineSegments,
      areaSegments,
      yTicks,
      xTicks,
      plotBottom,
      baselineY: yForPrice(startPrice),
      validPlotted,
    };
  }, [summary]);

  const activePoint =
    hoverIdx !== null
      ? geometry.validPlotted.find((vp) => vp.index === hoverIdx) ??
        geometry.validPlotted[geometry.validPlotted.length - 1]
      : geometry.validPlotted[geometry.validPlotted.length - 1];

  const handleMouseMove = (e: React.MouseEvent<SVGSVGElement>) => {
    if (isSingleLineOnly || geometry.validPlotted.length === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const scaleX = CHART_WIDTH / Math.max(rect.width, 1);
    const svgX = (e.clientX - rect.left) * scaleX;
    let nearest = geometry.validPlotted[0];
    let bestDist = Math.abs(svgX - nearest.x);
    for (const vp of geometry.validPlotted) {
      const d = Math.abs(svgX - vp.x);
      if (d < bestDist) {
        bestDist = d;
        nearest = vp;
      }
    }
    setHoverIdx(nearest.index);
  };

  const hoverDeltaPct = activePoint
    ? ((activePoint.price - summary.startPrice) / summary.startPrice) * 100
    : 0;
  const isHovering = hoverIdx !== null && activePoint !== undefined;

  return (
    <div className="mt-2.5 select-none">
      {/* Period stats strip */}
      <div className="mb-2 grid grid-cols-3 gap-1.5 text-[11px]">
        <div className="rounded-md border border-slate-100 bg-slate-50/80 px-2 py-1">
          <div className="text-[10px] text-slate-400">
            현재가 ({summary.endLabel})
          </div>
          <div className="font-bold text-slate-800 tabular-nums">
            {formatDetailedPrice(summary.endPrice)}
          </div>
        </div>
        <div className="rounded-md border border-slate-100 bg-slate-50/80 px-2 py-1">
          <div className="text-[10px] text-slate-400">
            최고가 ({summary.maxPoint.label})
          </div>
          <div className="font-semibold text-emerald-700 tabular-nums">
            {formatDetailedPrice(summary.maxPoint.price)}
          </div>
        </div>
        <div className="rounded-md border border-slate-100 bg-slate-50/80 px-2 py-1">
          <div className="text-[10px] text-slate-400">
            최저가 ({summary.minPoint.label})
          </div>
          <div className="font-semibold text-rose-600 tabular-nums">
            {formatDetailedPrice(summary.minPoint.price)}
          </div>
        </div>
      </div>

      {/* Interactive SVG Area/Line chart */}
      <div className="relative">
        {isHovering && activePoint && (
          <div
            className="pointer-events-none absolute top-1 z-10 rounded-md border border-slate-200 bg-white/95 px-2 py-1 text-[11px] shadow-sm backdrop-blur-[2px]"
            style={{
              left:
                activePoint.x > CHART_WIDTH * 0.56
                  ? Math.max(8, activePoint.x - 134)
                  : Math.min(CHART_WIDTH - 140, activePoint.x + 10),
            }}
          >
            <div className="flex items-center gap-2 font-medium text-slate-600 tabular-nums">
              <span>{activePoint.label}</span>
              <span
                className={
                  hoverDeltaPct >= 0 ? "text-emerald-600" : "text-rose-600"
                }
              >
                {hoverDeltaPct >= 0 ? "+" : ""}
                {hoverDeltaPct.toFixed(1)}%
              </span>
            </div>
            <div className="font-bold text-slate-900 tabular-nums">
              {formatDetailedPrice(activePoint.price)}
            </div>
          </div>
        )}

        <svg
          width={CHART_WIDTH}
          height={CHART_HEIGHT}
          viewBox={`0 0 ${CHART_WIDTH} ${CHART_HEIGHT}`}
          className="block overflow-visible"
          onMouseMove={handleMouseMove}
          onMouseLeave={() => setHoverIdx(null)}
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={strokeColor} stopOpacity={0.24} />
              <stop offset="100%" stopColor={strokeColor} stopOpacity={0.02} />
            </linearGradient>
          </defs>

          {/* Horizontal grid & right Y-axis labels */}
          {geometry.yTicks.map((tick, idx) => (
            <g key={idx}>
              <line
                x1={PAD.left}
                x2={PAD.left + PLOT_WIDTH}
                y1={tick.y}
                y2={tick.y}
                stroke="#eef2f6"
                strokeWidth={1}
              />
              <text
                x={PAD.left + PLOT_WIDTH + 6}
                y={tick.y + 3.5}
                fill="#64748b"
                fontSize={10.5}
                className="tabular-nums"
              >
                {formatChartPrice(tick.val)}
              </text>
            </g>
          ))}

          {/* X-axis bottom line & year ticks */}
          <line
            x1={PAD.left}
            x2={PAD.left + PLOT_WIDTH}
            y1={geometry.plotBottom}
            y2={geometry.plotBottom}
            stroke="#e2e8f0"
            strokeWidth={1}
          />
          {geometry.xTicks.map((xt) => (
            <text
              key={`${xt.label}-${xt.x.toFixed(0)}`}
              x={xt.x}
              y={CHART_HEIGHT - 6}
              textAnchor="middle"
              fill="#64748b"
              fontSize={10.5}
              className="tabular-nums"
            >
              {xt.label}
            </text>
          ))}

          {/* Starting price reference baseline */}
          <line
            x1={PAD.left}
            x2={PAD.left + PLOT_WIDTH}
            y1={geometry.baselineY}
            y2={geometry.baselineY}
            stroke="#94a3b8"
            strokeWidth={1}
            strokeDasharray="3 3"
            strokeOpacity={0.7}
          />

          {/* Area fill */}
          {geometry.areaSegments.map((d, i) => (
            <path key={`a-${i}`} d={d} fill={`url(#${gradientId})`} />
          ))}

          {/* Price line */}
          {geometry.lineSegments.map((d, i) => (
            <path
              key={`l-${i}`}
              d={d}
              fill="none"
              stroke={strokeColor}
              strokeWidth={1.9}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ))}

          {/* Crosshair when hovering */}
          {isHovering && activePoint && (
            <line
              x1={activePoint.x}
              x2={activePoint.x}
              y1={PAD.top}
              y2={geometry.plotBottom}
              stroke="#94a3b8"
              strokeWidth={1}
              strokeDasharray="2 2"
            />
          )}

          {/* Highlight dot on active (latest or hovered) point */}
          {activePoint && (
            <g>
              <circle
                cx={activePoint.x}
                cy={activePoint.y}
                r={5.5}
                fill={strokeColor}
                fillOpacity={0.18}
              />
              <circle
                cx={activePoint.x}
                cy={activePoint.y}
                r={3}
                fill={strokeColor}
                stroke="#ffffff"
                strokeWidth={1.5}
              />
            </g>
          )}
        </svg>
      </div>

      <p className="mt-1 text-[10.5px] text-slate-400">
        액면분할 반영 월말 종가 기준 &middot; 배당 미조정
      </p>
    </div>
  );
}
