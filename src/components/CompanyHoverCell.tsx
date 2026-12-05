"use client";

import * as HoverCard from "@radix-ui/react-hover-card";
import type { CompanyDescription } from "@/types/screener";

interface CompanyHoverCellProps {
  ticker: string;
  company: string;
  countryKo: string;
  sectorKo: string;
  industryKo: string;
  description?: CompanyDescription;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
}

export default function CompanyHoverCell({
  ticker,
  company,
  countryKo,
  sectorKo,
  industryKo,
  description,
  isOpen,
  onOpenChange,
}: CompanyHoverCellProps) {
  const displayCompany = company || "-";
  const metaBadges = [countryKo, sectorKo, industryKo].filter(
    (label) => label && label !== "-"
  );

  return (
    <HoverCard.Root
      openDelay={250}
      closeDelay={100}
      open={isOpen}
      onOpenChange={onOpenChange}
    >
      <HoverCard.Trigger asChild>
        <span
          tabIndex={0}
          className={`block w-full max-w-full min-w-0 truncate cursor-default rounded px-1 py-0.5 transition-colors focus:outline-none ${
            isOpen
              ? "bg-[#e8f1fb] font-medium text-[#1d68b8]"
              : "text-slate-800 hover:text-[#1d68b8]"
          }`}
        >
          {displayCompany}
        </span>
      </HoverCard.Trigger>
      <HoverCard.Portal>
        <HoverCard.Content
          side="right"
          align="start"
          sideOffset={12}
          collisionPadding={16}
          avoidCollisions={true}
          className="hover-card-content z-50 w-[388px] rounded-xl border border-slate-200/90 bg-white p-4 shadow-[0_12px_36px_rgba(15,23,42,0.16)] focus:outline-none"
        >
          <div className="flex items-start justify-between gap-2.5">
            <h3 className="text-[14px] font-bold leading-snug text-slate-900 break-words">
              {displayCompany}
            </h3>
            <span className="shrink-0 rounded bg-[#e8f1fb] px-1.5 py-0.5 text-[11px] font-bold text-[#1d68b8]">
              {ticker}
            </span>
          </div>

          {metaBadges.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {metaBadges.map((label, idx) => (
                <span
                  key={`${idx}-${label}`}
                  className="rounded bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600"
                >
                  {label}
                </span>
              ))}
            </div>
          )}

          {description?.summary ? (
            <>
              <p className="mt-3 text-[13px] leading-relaxed text-slate-700">
                {description.summary}
              </p>

              <div className="mt-3 rounded-lg border border-slate-100 bg-slate-50/90 px-3 py-2 text-[12px] leading-snug text-slate-700">
                <span className="font-semibold text-[#1d68b8]">주요 사업:</span>{" "}
                <span>{description.coreBusiness}</span>
              </div>

              <p className="mt-2.5 text-[11px] text-slate-400">
                공식 영문 기업 개요 기반 한국어 요약
              </p>
            </>
          ) : (
            <p className="mt-3 rounded-lg bg-slate-50 px-3 py-2.5 text-[12.5px] text-slate-500">
              등록된 기업 개요가 없습니다.
            </p>
          )}
        </HoverCard.Content>
      </HoverCard.Portal>
    </HoverCard.Root>
  );
}
