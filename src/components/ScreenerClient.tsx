"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  BarChart3,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  FileSpreadsheet,
  FileText,
  KeyRound,
  Loader2,
  Search,
  X,
} from "lucide-react";
import ApiKeyModal from "@/components/ApiKeyModal";
import CompanyHoverCell from "@/components/CompanyHoverCell";
import DividendHoverCell from "@/components/DividendHoverCell";
import MetricHoverCell, { type MetricKey } from "@/components/MetricHoverCell";
import {
  formatMarketCap,
  formatPrice,
  formatUpdatedAt,
} from "@/lib/format";
import {
  translateCountry,
  translateIndustry,
  translateSector,
} from "@/lib/koreanLabels";
import type {
  CompanyDescriptionsMap,
  ScreenerData,
  StockItem,
} from "@/types/screener";

type SortKey =
  | "marketCap"
  | "per"
  | "dividendYield"
  | "latestRevenue"
  | "latestNetIncome"
  | "latestTotalAssets"
  | "latestTotalLiabilities";

type SortDir = "asc" | "desc";

interface SortConfig {
  key: SortKey;
  dir: SortDir;
}

const DEFAULT_SORT: SortConfig = { key: "marketCap", dir: "desc" };
const HEADER_METRIC_TOOLTIP = "직전 연간(10-K/20-F) 기준 · 매일 시총 반영 자동 갱신";

function getSortableValue(
  stock: StockItem,
  key: SortKey,
  fxRates?: Record<string, number>
): number | null {
  if (key === "marketCap") {
    return Number.isFinite(stock.marketCap) && stock.marketCap > 0
      ? stock.marketCap
      : null;
  }
  if (key === "per") {
    const val = stock.per;
    return typeof val === "number" && Number.isFinite(val) && val > 0
      ? val
      : null;
  }
  if (key === "dividendYield") {
    const val = stock.dividendYield;
    return typeof val === "number" && Number.isFinite(val) && val > 0
      ? val
      : null;
  }
  const raw = stock[key];
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  const cur = (stock.currency || "USD").trim().toUpperCase();
  if (cur === "USD") return raw;
  const rate = fxRates?.[cur];
  if (typeof rate === "number" && Number.isFinite(rate) && rate > 0) {
    return raw / rate;
  }
  return raw;
}

function formatPerCell(per: number | null | undefined, latestNetIncome: number | null) {
  if (typeof per !== "number" || !Number.isFinite(per) || per <= 0) {
    return {
      text: "-",
      isNull: true,
      title:
        latestNetIncome !== null && latestNetIncome <= 0
          ? "직전 연간 적자"
          : undefined,
    };
  }
  if (per > 999) {
    return {
      text: "999+",
      isNull: false,
      title: `실제 PER: ${per.toFixed(1)}배`,
    };
  }
  return {
    text: `${per.toFixed(1)}배`,
    isNull: false,
    title: undefined,
  };
}

interface ScreenerClientProps {
  data: ScreenerData;
}

const PAGE_SIZE = 50;
const GEMINI_API_KEY_STORAGE = "us_screener_gemini_api_key";

function getPageNumbers(current: number, total: number): (number | "ellipsis")[] {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  const pages: (number | "ellipsis")[] = [1];
  const left = Math.max(2, current - 1);
  const right = Math.min(total - 1, current + 1);

  if (left > 2) pages.push("ellipsis");
  for (let p = left; p <= right; p += 1) {
    pages.push(p);
  }
  if (right < total - 1) pages.push("ellipsis");
  pages.push(total);
  return pages;
}

export default function ScreenerClient({ data }: ScreenerClientProps) {
  const [searchQuery, setSearchQuery] = useState("");
  const [sortConfig, setSortConfig] = useState<SortConfig>(DEFAULT_SORT);
  const [currentPage, setCurrentPage] = useState(1);
  const [pageInput, setPageInput] = useState("1");
  const [activeHoverKey, setActiveHoverKey] = useState<string | null>(null);
  const [descriptions, setDescriptions] = useState<CompanyDescriptionsMap>({});
  const [downloadingTickers, setDownloadingTickers] = useState<Set<string>>(
    () => new Set()
  );
  const [excelMenu, setExcelMenu] = useState<{
    ticker: string;
    top: number;
    left: number;
  } | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [isApiKeyModalOpen, setIsApiKeyModalOpen] = useState(false);
  const [pendingExportTicker, setPendingExportTicker] = useState<string | null>(
    null
  );
  const [toast, setToast] = useState<{
    type: "error" | "success";
    message: string;
    action?: { label: string; onClick: () => void };
  } | null>(null);
  const tableContainerRef = useRef<HTMLDivElement>(null);
  const excelMenuRef = useRef<HTMLDivElement>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    try {
      const stored = window.localStorage.getItem(GEMINI_API_KEY_STORAGE);
      if (stored && stored.trim()) {
        setApiKey(stored.trim());
      }
    } catch {
      // Ignore localStorage read errors (e.g. restricted storage contexts).
    }
    return () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, []);

  const showToast = (
    type: "error" | "success",
    message: string,
    action?: { label: string; onClick: () => void }
  ) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ type, message, action });
    toastTimerRef.current = setTimeout(() => {
      setToast(null);
    }, 6000);
  };

  useEffect(() => {
    let cancelled = false;
    fetch("/data/company_descriptions.json")
      .then((res) => (res.ok ? res.json() : {}))
      .then((json: CompanyDescriptionsMap) => {
        if (!cancelled && json && typeof json === "object") {
          setDescriptions(json);
        }
      })
      .catch(() => {
        // Optional description data; keep table functional on missing/failed fetch.
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const filteredStocks = useMemo(() => {
    const raw = searchQuery.trim().toLowerCase();
    if (!raw) return data.stocks;
    const alt = raw.replace(/\./g, "-");
    return data.stocks.filter((stock) => {
      const ticker = stock.ticker.toLowerCase();
      const company = stock.company.toLowerCase();
      return (
        ticker.includes(raw) ||
        ticker.replace(/\./g, "-").includes(alt) ||
        company.includes(raw)
      );
    });
  }, [data.stocks, searchQuery]);

  const sortedStocks = useMemo(() => {
    const list = [...filteredStocks];
    list.sort((a, b) => {
      const aVal = getSortableValue(a, sortConfig.key, data.fxRates);
      const bVal = getSortableValue(b, sortConfig.key, data.fxRates);
      if (aVal === null && bVal === null) return a.rank - b.rank;
      if (aVal === null) return 1;
      if (bVal === null) return -1;
      if (aVal !== bVal) {
        return sortConfig.dir === "asc" ? aVal - bVal : bVal - aVal;
      }
      return a.rank - b.rank;
    });
    return list;
  }, [filteredStocks, sortConfig, data.fxRates]);

  const totalPages = Math.max(1, Math.ceil(sortedStocks.length / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const startIndex = (safePage - 1) * PAGE_SIZE;
  const pageStocks = sortedStocks.slice(startIndex, startIndex + PAGE_SIZE);
  const pageNumbers = getPageNumbers(safePage, totalPages);

  const handleSortClick = (key: SortKey) => {
    setSortConfig((prev) => {
      if (key === "marketCap") {
        if (prev.key !== "marketCap") return { key: "marketCap", dir: "desc" };
        return {
          key: "marketCap",
          dir: prev.dir === "desc" ? "asc" : "desc",
        };
      }
      if (prev.key !== key) {
        return { key, dir: key === "per" ? "asc" : "desc" };
      }
      if (key === "per") {
        return prev.dir === "asc" ? { key, dir: "desc" } : DEFAULT_SORT;
      }
      return prev.dir === "desc" ? { key, dir: "asc" } : DEFAULT_SORT;
    });
    setCurrentPage(1);
    setPageInput("1");
    setActiveHoverKey(null);
    setExcelMenu(null);
    tableContainerRef.current?.scrollTo({ top: 0 });
  };

  const handleSearchChange = (value: string) => {
    setSearchQuery(value);
    setCurrentPage(1);
    setPageInput("1");
    setActiveHoverKey(null);
    setExcelMenu(null);
  };

  const handlePageChange = (page: number) => {
    const clamped = Math.max(1, Math.min(totalPages, page));
    setCurrentPage(clamped);
    setPageInput(String(clamped));
    setActiveHoverKey(null);
    setExcelMenu(null);
    tableContainerRef.current?.scrollTo({ top: 0 });
  };

  const handlePageJumpSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const parsed = Number.parseInt(pageInput.trim(), 10);
    if (Number.isNaN(parsed)) {
      setPageInput(String(safePage));
      return;
    }
    handlePageChange(parsed);
  };

  const handleHoverOpenChange = (hoverKey: string, open: boolean) => {
    if (open) {
      setActiveHoverKey(hoverKey);
    } else {
      setActiveHoverKey((prev) => (prev === hoverKey ? null : prev));
    }
  };

  useEffect(() => {
    if (!excelMenu) return;

    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (excelMenuRef.current?.contains(target)) return;
      if (target?.closest?.('[data-excel-menu-trigger="true"]')) return;
      setExcelMenu(null);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setExcelMenu(null);
      }
    };

    const handleCloseOnMove = () => setExcelMenu(null);
    const tableEl = tableContainerRef.current;

    window.addEventListener("mousedown", handleMouseDown);
    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("resize", handleCloseOnMove);
    tableEl?.addEventListener("scroll", handleCloseOnMove);

    return () => {
      window.removeEventListener("mousedown", handleMouseDown);
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("resize", handleCloseOnMove);
      tableEl?.removeEventListener("scroll", handleCloseOnMove);
    };
  }, [excelMenu]);

  const handleOpenExcelMenu = (
    ticker: string,
    e: React.MouseEvent<HTMLButtonElement>
  ) => {
    if (downloadingTickers.has(ticker)) return;
    if (excelMenu?.ticker === ticker) {
      setExcelMenu(null);
      return;
    }

    const rect = e.currentTarget.getBoundingClientRect();
    const menuWidth = 228;
    const menuHeight = 132;
    const gap = 6;
    const margin = 12;

    const left = Math.max(
      margin,
      Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - margin)
    );
    const openBelow =
      rect.bottom + gap + menuHeight <= window.innerHeight - margin;
    const top = openBelow
      ? rect.bottom + gap
      : Math.max(margin, rect.top - menuHeight - gap);

    setActiveHoverKey(null);
    setExcelMenu({ ticker, top, left });
  };

  const handleExportExcel = async (
    ticker: string,
    language: "en" | "ko",
    overrideApiKey?: string
  ) => {
    if (downloadingTickers.has(ticker)) return;

    const keyToUse =
      language === "ko" ? (overrideApiKey ?? apiKey).trim() : "";
    if (language === "ko" && !keyToUse) {
      setPendingExportTicker(ticker);
      setIsApiKeyModalOpen(true);
      return;
    }

    setDownloadingTickers((prev) => {
      const next = new Set(prev);
      next.add(ticker);
      return next;
    });

    try {
      const res = await fetch("/api/export-excel", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(
          language === "ko"
            ? { ticker, language: "ko", apiKey: keyToUse }
            : { ticker, language: "en" }
        ),
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        const msg =
          typeof errBody?.error === "string" && errBody.error.trim()
            ? errBody.error
            : `${ticker} 재무제표 엑셀 생성에 실패했습니다.`;
        if (res.status === 401 && language === "ko") {
          showToast("error", msg, {
            label: "API 키 수정",
            onClick: () => {
              setToast(null);
              setPendingExportTicker(ticker);
              setIsApiKeyModalOpen(true);
            },
          });
        } else {
          showToast("error", msg);
        }
        return;
      }

      const blob = await res.blob();
      if (blob.size === 0) {
        showToast("error", `${ticker} 엑셀 파일이 비어 있습니다.`);
        return;
      }

      const encodedHeader = res.headers.get("X-File-Name");
      const fileName = encodedHeader
        ? decodeURIComponent(encodedHeader)
        : `${ticker}_10Y_Financials_${language === "ko" ? "KO" : "EN"}.xlsx`;

      const downloadUrl = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = downloadUrl;
      link.download = fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(downloadUrl);

      showToast("success", `${fileName} 다운로드가 완료되었습니다.`);
    } catch {
      showToast(
        "error",
        `${ticker} 재무제표 엑셀 요청 중 네트워크 오류가 발생했습니다.`
      );
    } finally {
      setDownloadingTickers((prev) => {
        const next = new Set(prev);
        next.delete(ticker);
        return next;
      });
    }
  };

  const handleOpenApiKeyModal = () => {
    setExcelMenu(null);
    setPendingExportTicker(null);
    setIsApiKeyModalOpen(true);
  };

  const handleCloseApiKeyModal = () => {
    setIsApiKeyModalOpen(false);
    setPendingExportTicker(null);
  };

  const handleSaveApiKey = (nextKey: string) => {
    const trimmed = nextKey.trim();
    if (!trimmed) return;
    try {
      window.localStorage.setItem(GEMINI_API_KEY_STORAGE, trimmed);
    } catch {
      // Continue with in-memory key if localStorage is restricted.
    }
    setApiKey(trimmed);
    const queuedTicker = pendingExportTicker;
    setIsApiKeyModalOpen(false);
    setPendingExportTicker(null);

    if (queuedTicker) {
      void handleExportExcel(queuedTicker, "ko", trimmed);
    } else {
      showToast("success", "Gemini API 키가 브라우저에 저장되었습니다.");
    }
  };

  const handleDeleteApiKey = () => {
    try {
      window.localStorage.removeItem(GEMINI_API_KEY_STORAGE);
    } catch {
      // Ignore storage removal errors.
    }
    setApiKey("");
    setIsApiKeyModalOpen(false);
    setPendingExportTicker(null);
    showToast("success", "저장된 Gemini API 키가 삭제되었습니다.");
  };

  const hasApiKey = apiKey.trim().length > 0;
  const isFiltered = searchQuery.trim().length > 0;
  const showingFrom = sortedStocks.length === 0 ? 0 : startIndex + 1;
  const showingTo = startIndex + pageStocks.length;

  const renderSortableHeader = (
    key: SortKey,
    label: string,
    thClassName: string,
    tooltipText?: string
  ) => {
    const isActive = sortConfig.key === key;
    const ariaSort = isActive
      ? sortConfig.dir === "asc"
        ? "ascending"
        : "descending"
      : "none";

    return (
      <th className={thClassName} aria-sort={ariaSort}>
        <div className="group relative inline-flex items-center justify-end">
          <button
            type="button"
            onClick={() => handleSortClick(key)}
            title={tooltipText}
            className={`inline-flex items-center gap-0.5 rounded px-1 py-0.5 -mx-1 transition-colors focus:outline-none ${
              isActive
                ? "font-bold text-[#1d68b8]"
                : "text-slate-500 hover:bg-slate-100 hover:text-slate-800"
            }`}
          >
            <span>{label}</span>
            <span
              aria-hidden="true"
              className={`text-[10px] leading-none ${
                isActive
                  ? "text-[#1d68b8]"
                  : "text-slate-400 opacity-0 transition-opacity group-hover:opacity-100"
              }`}
            >
              {isActive ? (sortConfig.dir === "asc" ? "▲" : "▼") : "⇅"}
            </span>
          </button>
          {tooltipText && (
            <div
              role="tooltip"
              className="pointer-events-none absolute right-0 top-full z-30 mt-1.5 hidden w-max max-w-[235px] whitespace-normal rounded-md border border-slate-200 bg-slate-900 px-2.5 py-1.5 text-left text-[11px] font-normal leading-snug text-white shadow-lg group-hover:block"
            >
              {tooltipText}
            </div>
          )}
        </div>
      </th>
    );
  };

  return (
    <div className="min-h-screen bg-white text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-[1680px] flex-wrap items-center justify-between gap-x-4 gap-y-2.5 px-4 py-3.5 sm:px-6">
          <div className="flex flex-wrap items-baseline gap-x-3.5 gap-y-1">
            <div className="flex items-center gap-2">
              <BarChart3 className="h-5 w-5 shrink-0 text-[#1d68b8]" />
              <h1 className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap">
                미국 상장기업 스크리너
              </h1>
            </div>
            <div className="flex items-center gap-2.5 text-xs text-slate-500 whitespace-nowrap">
              <span>기준일 {formatUpdatedAt(data.updatedAt)}</span>
              <span className="text-slate-300">|</span>
              <span className="tabular-nums">
                {isFiltered ? (
                  <>
                    총 {data.totalCount.toLocaleString()}개 중{" "}
                    <strong className="font-semibold text-[#1d68b8]">
                      {filteredStocks.length.toLocaleString()}
                    </strong>
                    개 표시
                  </>
                ) : (
                  <>
                    총{" "}
                    <strong className="font-semibold text-[#1d68b8]">
                      {data.totalCount.toLocaleString()}
                    </strong>
                    개 기업
                  </>
                )}
              </span>
            </div>
          </div>

          <div className="flex w-full flex-wrap items-center gap-2 lg:w-auto lg:justify-end">
            <a
              href="https://blog.naver.com/jiniand1004"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50/70 px-2.5 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap transition-colors hover:border-[#1d68b8]/40 hover:bg-[#f1f6fc] hover:text-[#1d68b8]"
            >
              <FileText className="h-3.5 w-3.5 text-[#1d68b8]" />
              <span>10개년 재무제표 분석 블로그</span>
              <ExternalLink className="h-3 w-3 opacity-60" />
            </a>

            <a
              href="https://www.yes24.com/product/goods/124838987"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex shrink-0 items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50/70 px-2.5 py-1.5 text-xs font-medium text-slate-700 whitespace-nowrap transition-colors hover:border-[#1d68b8]/40 hover:bg-[#f1f6fc] hover:text-[#1d68b8]"
            >
              <BookOpen className="h-3.5 w-3.5 text-[#1d68b8]" />
              <span>재무제표 분석방법 도서 구매</span>
              <ExternalLink className="h-3 w-3 opacity-60" />
            </a>

            <span
              aria-hidden="true"
              className="mx-0.5 hidden h-4 w-px bg-slate-200 xl:block"
            />

            <div className="relative min-w-[200px] flex-1 sm:w-60 sm:flex-none">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => handleSearchChange(e.target.value)}
                placeholder="티커 또는 기업명 검색..."
                aria-label="티커 또는 기업명 검색"
                className="w-full rounded-md border border-slate-300 bg-white py-1.5 pl-9 pr-8 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#1d68b8] focus:outline-none focus:ring-2 focus:ring-[#1d68b8]/15"
              />
              {isFiltered && (
                <button
                  type="button"
                  onClick={() => handleSearchChange("")}
                  aria-label="검색어 지우기"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={handleOpenApiKeyModal}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                hasApiKey
                  ? "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100/70"
                  : "border-slate-300 bg-white text-slate-700 hover:border-[#1d68b8]/40 hover:bg-[#f1f6fc] hover:text-[#1d68b8]"
              }`}
            >
              <KeyRound
                className={`h-3.5 w-3.5 ${
                  hasApiKey ? "text-emerald-600" : "text-slate-500"
                }`}
              />
              {hasApiKey && (
                <span
                  aria-hidden="true"
                  className="h-2 w-2 rounded-full bg-emerald-500"
                />
              )}
              <span>{hasApiKey ? "API 키 등록됨" : "API 키 설정"}</span>
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-[1680px] px-4 py-4 sm:px-6">
        <div
          ref={tableContainerRef}
          className="max-h-[calc(100vh-152px)] overflow-auto rounded-lg border border-slate-200 bg-white"
        >
          <table className="w-full min-w-[1200px] table-fixed border-collapse text-left text-[12.5px]">
            <colgroup>
              <col className="w-[42px]" />
              <col className="w-[64px]" />
              <col />
              <col className="w-[86px]" />
              <col className="w-[66px]" />
              <col className="w-[72px]" />
              <col className="w-[64px]" />
              <col className="w-[86px]" />
              <col className="w-[124px]" />
              <col className="w-[84px]" />
              <col className="w-[84px]" />
              <col className="w-[84px]" />
              <col className="w-[84px]" />
              <col className="w-[74px]" />
            </colgroup>
            <thead className="sticky top-0 z-20 bg-white text-[11.5px] font-semibold text-slate-500 whitespace-nowrap shadow-[inset_0_-1px_0_0_#e2e8f0]">
              <tr>
                <th className="px-1.5 py-2.5 text-right">순위</th>
                <th className="px-1.5 py-2.5">티커</th>
                <th className="pl-1.5 pr-3 py-2.5">기업명</th>
                {renderSortableHeader(
                  "marketCap",
                  "시가총액",
                  "px-1.5 py-2.5 text-right"
                )}
                {renderSortableHeader(
                  "per",
                  "PER",
                  "px-1.5 py-2.5 text-right",
                  HEADER_METRIC_TOOLTIP
                )}
                {renderSortableHeader(
                  "dividendYield",
                  "배당률",
                  "px-1.5 py-2.5 text-right",
                  HEADER_METRIC_TOOLTIP
                )}
                <th className="px-1.5 py-2.5">국가</th>
                <th className="px-1.5 py-2.5">섹터</th>
                <th className="px-1.5 py-2.5">산업</th>
                {renderSortableHeader(
                  "latestRevenue",
                  "매출액",
                  "px-1.5 py-2.5 text-right"
                )}
                {renderSortableHeader(
                  "latestNetIncome",
                  "순이익",
                  "px-1.5 py-2.5 text-right"
                )}
                {renderSortableHeader(
                  "latestTotalAssets",
                  "총자산",
                  "px-1.5 py-2.5 text-right"
                )}
                {renderSortableHeader(
                  "latestTotalLiabilities",
                  "총부채",
                  "px-1.5 py-2.5 text-right"
                )}
                <th className="px-1.5 py-2.5 text-center">재무제표</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {pageStocks.length === 0 ? (
                <tr>
                  <td
                    colSpan={14}
                    className="px-4 py-14 text-center text-sm text-slate-500"
                  >
                    <p>
                      &ldquo;{searchQuery.trim()}&rdquo;에 해당하는 기업이
                      없습니다.
                    </p>
                    <button
                      type="button"
                      onClick={() => handleSearchChange("")}
                      className="mt-2 inline-flex items-center rounded-md border border-slate-300 bg-white px-3 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                    >
                      검색 초기화
                    </button>
                  </td>
                </tr>
              ) : (
                pageStocks.map((stock) => {
                  const isActiveRow =
                    activeHoverKey?.startsWith(`${stock.ticker}:`) ?? false;
                  const countryKo = translateCountry(stock.country);
                  const sectorKo = translateSector(stock.sector);
                  const industryKo = translateIndustry(stock.industry);

                  const metrics: {
                    key: MetricKey;
                    latest: number | null;
                    history: typeof stock.revenueHistory;
                    padClass: string;
                  }[] = [
                    {
                      key: "revenue",
                      latest: stock.latestRevenue,
                      history: stock.revenueHistory,
                      padClass: "px-1.5",
                    },
                    {
                      key: "netIncome",
                      latest: stock.latestNetIncome,
                      history: stock.netIncomeHistory,
                      padClass: "px-1.5",
                    },
                    {
                      key: "totalAssets",
                      latest: stock.latestTotalAssets,
                      history: stock.assetsHistory,
                      padClass: "px-1.5",
                    },
                    {
                      key: "totalLiabilities",
                      latest: stock.latestTotalLiabilities,
                      history: stock.liabilitiesHistory,
                      padClass: "px-1.5",
                    },
                  ];
                  const isDownloading = downloadingTickers.has(stock.ticker);
                  const perDisplay = formatPerCell(
                    stock.per,
                    stock.latestNetIncome
                  );

                  return (
                    <tr
                      key={stock.ticker}
                      className={`transition-colors ${
                        isActiveRow
                          ? "bg-[#e8f1fb]"
                          : "bg-white hover:bg-[#f1f6fc]"
                      }`}
                    >
                      <td className="px-1.5 py-2 text-right text-xs text-slate-400 tabular-nums">
                        {stock.rank.toLocaleString()}
                      </td>
                      <td className="px-1.5 py-2 font-bold text-[#1d68b8] whitespace-nowrap">
                        {stock.ticker}
                      </td>
                      <td className="min-w-0 pl-0.5 pr-3 py-2 text-slate-800">
                        <CompanyHoverCell
                          ticker={stock.ticker}
                          company={stock.company}
                          countryKo={countryKo}
                          sectorKo={sectorKo}
                          industryKo={industryKo}
                          description={descriptions[stock.ticker]}
                          isOpen={activeHoverKey === `${stock.ticker}:company`}
                          onOpenChange={(open) =>
                            handleHoverOpenChange(
                              `${stock.ticker}:company`,
                              open
                            )
                          }
                        />
                      </td>
                      <td className="px-1.5 py-1.5 text-right tabular-nums whitespace-nowrap">
                        <div className="font-medium leading-tight text-slate-800">
                          {formatMarketCap(stock.marketCap)}
                        </div>
                        <div className="mt-0.5 text-[11px] leading-tight text-slate-400">
                          {formatPrice(stock.price)}
                        </div>
                      </td>
                      <td
                        className={`px-1.5 py-2 text-right tabular-nums whitespace-nowrap ${
                          perDisplay.isNull
                            ? "text-slate-400"
                            : "text-slate-800"
                        }`}
                        title={perDisplay.title}
                      >
                        {perDisplay.text}
                      </td>
                      <td className="px-1.5 py-2 text-right whitespace-nowrap">
                        <DividendHoverCell
                          ticker={stock.ticker}
                          company={stock.company}
                          currency={stock.currency}
                          dividendYield={stock.dividendYield}
                          history={stock.dividendsHistory}
                          isOpen={activeHoverKey === `${stock.ticker}:dividend`}
                          onOpenChange={(open) =>
                            handleHoverOpenChange(
                              `${stock.ticker}:dividend`,
                              open
                            )
                          }
                        />
                      </td>
                      <td
                        className="truncate px-1.5 py-2 text-slate-700"
                        title={countryKo}
                      >
                        {countryKo}
                      </td>
                      <td
                        className="truncate px-1.5 py-2 text-slate-700"
                        title={sectorKo}
                      >
                        {sectorKo}
                      </td>
                      <td
                        className="truncate px-1.5 py-2 text-slate-600"
                        title={industryKo}
                      >
                        {industryKo}
                      </td>
                      {metrics.map((m) => {
                        const hoverKey = `${stock.ticker}:${m.key}`;
                        return (
                          <td
                            key={m.key}
                            className={`${m.padClass} py-2 text-right whitespace-nowrap`}
                          >
                            <MetricHoverCell
                              ticker={stock.ticker}
                              company={stock.company}
                              currency={stock.currency}
                              metricKey={m.key}
                              latestValue={m.latest}
                              history={m.history}
                              isOpen={activeHoverKey === hoverKey}
                              onOpenChange={(open) =>
                                handleHoverOpenChange(hoverKey, open)
                              }
                            />
                          </td>
                        );
                      })}
                      <td className="px-1.5 py-1.5 text-center whitespace-nowrap">
                        <button
                          type="button"
                          data-excel-menu-trigger="true"
                          onClick={(e) => handleOpenExcelMenu(stock.ticker, e)}
                          disabled={isDownloading}
                          aria-haspopup="menu"
                          aria-expanded={excelMenu?.ticker === stock.ticker}
                          aria-label={`${stock.ticker} 10년 재무제표 엑셀 다운로드`}
                          className={`inline-flex items-center justify-center gap-1 rounded border px-2 py-1 text-[11px] font-medium transition-colors ${
                            isDownloading
                              ? "cursor-wait border-blue-200 bg-blue-50 text-[#1d68b8]"
                              : excelMenu?.ticker === stock.ticker
                              ? "border-[#1d68b8] bg-[#e8f1fb] text-[#1d68b8]"
                              : "border-slate-200 bg-white text-slate-700 hover:border-[#1d68b8]/40 hover:bg-[#f1f6fc] hover:text-[#1d68b8]"
                          }`}
                        >
                          {isDownloading ? (
                            <>
                              <Loader2 className="h-3 w-3 animate-spin" />
                              <span>생성 중</span>
                            </>
                          ) : (
                            <>
                              <FileSpreadsheet className="h-3.5 w-3.5 text-[#16a34a]" />
                              <span>엑셀</span>
                            </>
                          )}
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <div className="mt-4 flex flex-col items-center justify-between gap-3 text-xs text-slate-500 sm:flex-row">
          <div className="tabular-nums">
            총{" "}
            <span className="font-medium text-slate-700">
              {sortedStocks.length.toLocaleString()}
            </span>
            개 중{" "}
            <span className="font-medium text-slate-700">
              {showingFrom.toLocaleString()}&ndash;{showingTo.toLocaleString()}
            </span>{" "}
            표시
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2">
            <nav
              aria-label="페이지네이션"
              className="flex items-center gap-1 select-none"
            >
              <button
                type="button"
                onClick={() => handlePageChange(safePage - 1)}
                disabled={safePage <= 1}
                className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-45"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                이전
              </button>

              {pageNumbers.map((item, idx) =>
                item === "ellipsis" ? (
                  <span
                    key={`ellipsis-${idx}`}
                    className="px-1.5 py-1 text-slate-400"
                  >
                    &hellip;
                  </span>
                ) : (
                  <button
                    key={item}
                    type="button"
                    onClick={() => handlePageChange(item)}
                    aria-current={item === safePage ? "page" : undefined}
                    className={`min-w-[32px] rounded border px-2 py-1.5 text-xs font-medium tabular-nums transition-colors ${
                      item === safePage
                        ? "border-[#1d68b8] bg-[#1d68b8] text-white"
                        : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    {item}
                  </button>
                )
              )}

              <button
                type="button"
                onClick={() => handlePageChange(safePage + 1)}
                disabled={safePage >= totalPages}
                className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-45"
              >
                다음
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </nav>

            {totalPages > 7 && (
              <form
                onSubmit={handlePageJumpSubmit}
                className="flex items-center gap-1.5 border-l border-slate-200 pl-2"
              >
                <input
                  type="text"
                  inputMode="numeric"
                  value={pageInput}
                  onChange={(e) =>
                    setPageInput(e.target.value.replace(/[^0-9]/g, ""))
                  }
                  aria-label="이동할 페이지 번호"
                  className="w-12 rounded border border-slate-200 bg-white px-2 py-1 text-center text-xs text-slate-700 tabular-nums focus:border-[#1d68b8] focus:outline-none"
                />
                <span className="text-slate-400 tabular-nums">
                  / {totalPages}
                </span>
                <button
                  type="submit"
                  className="rounded border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  이동
                </button>
              </form>
            )}
          </div>
        </div>
      </main>

      {excelMenu && (
        <div
          ref={excelMenuRef}
          role="menu"
          aria-label={`${excelMenu.ticker} 재무제표 다운로드 방식 선택`}
          style={{ top: excelMenu.top, left: excelMenu.left }}
          className="fixed z-40 w-[228px] overflow-hidden rounded-lg border border-slate-200 bg-white py-1 shadow-xl"
        >
          <div className="border-b border-slate-100 px-3 py-1.5 text-[11px] font-semibold text-slate-500">
            {excelMenu.ticker} 10년치 재무제표
          </div>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const ticker = excelMenu.ticker;
              setExcelMenu(null);
              void handleExportExcel(ticker, "en");
            }}
            className="flex w-full items-start gap-2.5 px-3 py-2 text-left transition-colors hover:bg-[#f1f6fc]"
          >
            <FileSpreadsheet className="mt-0.5 h-4 w-4 shrink-0 text-[#16a34a]" />
            <div>
              <div className="text-xs font-semibold text-slate-900">
                영문 원문 (.xlsx)
              </div>
              <div className="text-[11px] text-slate-500">
                API 키 불필요 · 즉시 다운로드
              </div>
            </div>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const ticker = excelMenu.ticker;
              setExcelMenu(null);
              void handleExportExcel(ticker, "ko");
            }}
            className="flex w-full items-start gap-2.5 border-t border-slate-100 px-3 py-2 text-left transition-colors hover:bg-[#f1f6fc]"
          >
            <KeyRound
              className={`mt-0.5 h-4 w-4 shrink-0 ${
                hasApiKey ? "text-emerald-600" : "text-[#1d68b8]"
              }`}
            />
            <div>
              <div className="text-xs font-semibold text-slate-900">
                한글 번역 (.xlsx)
              </div>
              <div
                className={`text-[11px] ${
                  hasApiKey ? "text-emerald-700" : "text-slate-500"
                }`}
              >
                {hasApiKey ? "등록된 키로 다운로드" : "Gemini API 키 필요"}
              </div>
            </div>
          </button>
        </div>
      )}

      {toast && (
        <div
          role="alert"
          className={`fixed bottom-5 right-5 z-50 flex max-w-md items-start gap-2.5 rounded-lg border px-4 py-3 text-xs shadow-lg ${
            toast.type === "error"
              ? "border-red-200 bg-red-50 text-red-800"
              : "border-emerald-200 bg-emerald-50 text-emerald-800"
          }`}
        >
          <div className="flex-1 space-y-2">
            <p className="leading-relaxed">{toast.message}</p>
            {toast.action && (
              <button
                type="button"
                onClick={toast.action.onClick}
                className="inline-flex items-center rounded border border-red-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-red-700 transition-colors hover:bg-red-100/60"
              >
                {toast.action.label}
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => setToast(null)}
            aria-label="알림 닫기"
            className="shrink-0 rounded p-0.5 opacity-70 hover:opacity-100"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      <ApiKeyModal
        isOpen={isApiKeyModalOpen}
        currentApiKey={apiKey}
        pendingTicker={pendingExportTicker}
        onClose={handleCloseApiKeyModal}
        onSave={handleSaveApiKey}
        onDelete={handleDeleteApiKey}
      />
    </div>
  );
}
