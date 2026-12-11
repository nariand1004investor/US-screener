"use client";

import * as HoverCard from "@radix-ui/react-hover-card";
import PriceHistoryChart, {
  summarizePriceHistory,
} from "@/components/PriceHistoryChart";
import { formatMarketCap, formatPrice } from "@/lib/format";
import type { PriceHistoryTuple } from "@/types/screener";

interface PriceHoverCellProps {
  ticker: string;
  company: string;
  marketCap: number;
  price: number | null;
  historyTuple?: PriceHistoryTuple;
  historyStatus: "loading" | "loaded" | "error";
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
}

export default function PriceHoverCell({
  ticker,
  company,
  marketCap,
  price,
  historyTuple,
  historyStatus,
  isOpen,
  onOpenChange,
}: PriceHoverCellProps) {
  const mcapText = formatMarketCap(marketCap);
  const priceText = formatPrice(price);
  const summary = summarizePriceHistory(historyTuple);
  const isPositive = summary ? summary.totalReturnPct >= 0 : true;
  const periodMonths = summary ? summary.validPoints.length : 0;

  return (
    <HoverCard.Root
      openDelay={150}
      closeDelay={100}
      open={isOpen}
      onOpenChange={onOpenChange}
    >
      <HoverCard.Trigger asChild>
        <div
          tabIndex={0}
          className={`inline-block w-full cursor-default rounded px-1 py-0.5 transition-colors focus:outline-none ${
            isOpen
              ? "bg-[#dbeafe] text-[#1d68b8]"
              : "hover:bg-[#f1f6fc]"
          }`}
        >
          <div
            className={`font-medium leading-tight transition-colors ${
              isOpen ? "text-[#1d68b8]" : "text-slate-800"
            }`}
          >
            {mcapText}
          </div>
          <div
            className={`mt-0.5 inline-block border-b border-dotted text-[11px] leading-tight transition-colors ${
              isOpen
                ? "border-[#1d68b8] font-medium text-[#1d68b8]"
                : "border-slate-300 text-slate-500"
            }`}
          >
            {priceText}
          </div>
        </div>
      </HoverCard.Trigger>
      <HoverCard.Portal>
        <HoverCard.Content
          side="right"
          align="center"
          sideOffset={14}
          collisionPadding={16}
          avoidCollisions={true}
          className="hover-card-content z-50 w-[464px] rounded-xl border border-slate-200/90 bg-white p-4 shadow-[0_12px_36px_rgba(15,23,42,0.16)] focus:outline-none"
        >
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <h3 className="text-sm leading-tight">
                  <span className="font-bold text-[#1d68b8]">{ticker}</span>{" "}
                  <span className="font-semibold text-slate-900">
                    월봉 주가 추이
                  </span>
                </h3>
                {summary && (
                  <span
                    className={`rounded px-1.5 py-0.5 text-[11px] font-bold tabular-nums ${
                      isPositive
                        ? "bg-emerald-50 text-emerald-700"
                        : "bg-red-50 text-red-700"
                    }`}
                  >
                    {summary.totalReturnPct >= 0 ? "+" : ""}
                    {summary.totalReturnPct.toFixed(1)}%
                  </span>
                )}
                {summary && summary.cagrPct !== null && (
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-600 tabular-nums">
                    CAGR {summary.cagrPct >= 0 ? "+" : ""}
                    {summary.cagrPct.toFixed(1)}%
                  </span>
                )}
              </div>
              <p className="mt-0.5 text-xs text-slate-500 tabular-nums">
                {summary
                  ? `${summary.startLabel} ~ ${summary.endLabel} (${periodMonths}개월)`
                  : `현재 시총 ${mcapText} · 주가 ${priceText}`}
              </p>
            </div>
            <span className="max-w-[130px] shrink-0 truncate text-[11px] font-medium text-slate-400">
              {company}
            </span>
          </div>

          {summary ? (
            <PriceHistoryChart summary={summary} />
          ) : (
            <div className="mt-3 rounded-lg border border-slate-100 bg-slate-50/90 px-3 py-5 text-center text-xs text-slate-500">
              {historyStatus === "loading"
                ? "월봉 주가 데이터를 불러오는 중입니다..."
                : "수집된 10년 월봉 주가 데이터가 없습니다."}
            </div>
          )}
        </HoverCard.Content>
      </HoverCard.Portal>
    </HoverCard.Root>
  );
}
