"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowDownRight,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  Download,
  FileSpreadsheet,
  Globe,
  History,
  ListFilter,
  Lock,
  LogOut,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  TrendingUp,
  Users,
  X,
} from "lucide-react";
import type {
  AnalyticsDateRange,
  AnalyticsSummary,
  DownloadLanguageFilter,
  FilteredDownloadLogsResponse,
  TickerDownloadStatItem,
  TickerDownloadStatsResponse,
} from "@/lib/analytics";
import { translateSector } from "@/lib/koreanLabels";

interface AdminDashboardProps {
  initialAuthenticated: boolean;
}

type AdminTab = "summary" | "tickers" | "logs";
type TickerSortKey = "count" | "recent" | "unique" | "elapsed";

const DATE_RANGE_OPTIONS: { key: AnalyticsDateRange; label: string }[] = [
  { key: "today", label: "오늘" },
  { key: "7d", label: "최근 7일" },
  { key: "30d", label: "최근 30일" },
  { key: "all", label: "전체" },
];

function formatPct(num: number, den: number): string {
  if (!den || den <= 0) return "0.0%";
  return `${((num / den) * 100).toFixed(1)}%`;
}

function formatKstDateTime(iso: string | null | undefined): string {
  if (!iso) return "-";
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Seoul",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).formatToParts(new Date(iso));
    const map: Record<string, string> = {};
    for (const p of parts) {
      map[p.type] = p.value;
    }
    const hour = map.hour === "24" ? "00" : map.hour;
    return `${map.year}-${map.month}-${map.day} ${hour}:${map.minute}:${map.second}`;
  } catch {
    return iso;
  }
}

function getClientKstDate(): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Seoul",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function formatRangeBadge(
  range: AnalyticsDateRange,
  startDate?: string | null,
  endDate?: string | null
): string {
  if (range === "all") return "전체 기간 (누적)";
  if (startDate && endDate) {
    return startDate === endDate
      ? `${startDate} (KST)`
      : `${startDate} ~ ${endDate} (KST)`;
  }
  return range === "today" ? "오늘 (KST)" : `${range} (KST)`;
}

function escapeCsvCell(value: string | number | null | undefined): string {
  const str = value === null || value === undefined ? "" : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function DeltaBadge({
  current,
  previous,
}: {
  current: number;
  previous: number;
}) {
  const diff = current - previous;
  if (diff === 0) {
    return (
      <span className="inline-flex items-center rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600 tabular-nums">
        전일 동일 (0)
      </span>
    );
  }
  const positive = diff > 0;
  return (
    <span
      className={`inline-flex items-center gap-0.5 rounded-full px-2 py-0.5 text-[11px] font-medium tabular-nums ${
        positive
          ? "bg-emerald-50 text-emerald-700"
          : "bg-rose-50 text-rose-700"
      }`}
    >
      {positive ? (
        <ArrowUpRight className="h-3 w-3" />
      ) : (
        <ArrowDownRight className="h-3 w-3" />
      )}
      전일 대비 {positive ? `+${diff.toLocaleString()}` : diff.toLocaleString()}
    </span>
  );
}

function DateRangeButtons({
  value,
  onChange,
}: {
  value: AnalyticsDateRange;
  onChange: (next: AnalyticsDateRange) => void;
}) {
  return (
    <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
      {DATE_RANGE_OPTIONS.map((opt) => (
        <button
          key={opt.key}
          type="button"
          onClick={() => onChange(opt.key)}
          className={`rounded-md px-3 py-1 font-medium transition-colors ${
            value === opt.key
              ? "bg-white text-[#1d68b8] shadow-xs"
              : "text-slate-600 hover:text-slate-900"
          }`}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

export default function AdminDashboard({
  initialAuthenticated,
}: AdminDashboardProps) {
  const [authenticated, setAuthenticated] = useState(initialAuthenticated);
  const [password, setPassword] = useState("");
  const [loginError, setLoginError] = useState("");
  const [loggingIn, setLoggingIn] = useState(false);

  const [activeTab, setActiveTab] = useState<AdminTab>("summary");

  // Tab 1 state
  const [stats, setStats] = useState<AnalyticsSummary | null>(null);
  const [loadingStats, setLoadingStats] = useState(initialAuthenticated);
  const [statsError, setStatsError] = useState("");
  const [periodTab, setPeriodTab] = useState<"daily" | "monthly">("daily");

  // Tab 2 state (ticker stats)
  const [tickerRange, setTickerRange] = useState<AnalyticsDateRange>("7d");
  const [tickerStats, setTickerStats] =
    useState<TickerDownloadStatsResponse | null>(null);
  const [loadingTickers, setLoadingTickers] = useState(false);
  const [tickerError, setTickerError] = useState("");
  const [tickerQuery, setTickerQuery] = useState("");
  const [tickerLang, setTickerLang] = useState<DownloadLanguageFilter>("all");
  const [tickerSort, setTickerSort] = useState<TickerSortKey>("count");

  // Tab 3 state (download logs)
  const [logRange, setLogRange] = useState<AnalyticsDateRange>("7d");
  const [logLang, setLogLang] = useState<DownloadLanguageFilter>("all");
  const [logQuery, setLogQuery] = useState("");
  const [debouncedLogQuery, setDebouncedLogQuery] = useState("");
  const [logsData, setLogsData] =
    useState<FilteredDownloadLogsResponse | null>(null);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [logsError, setLogsError] = useState("");

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedLogQuery(logQuery.trim());
    }, 250);
    return () => window.clearTimeout(timer);
  }, [logQuery]);

  const fetchSummaryStats = useCallback(async () => {
    setLoadingStats(true);
    setStatsError("");
    try {
      const res = await fetch("/api/admin/stats", {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
      });
      if (res.status === 401) {
        setAuthenticated(false);
        setStats(null);
        return;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = (await res.json()) as AnalyticsSummary;
      setStats(data);
    } catch {
      setStatsError(
        "요약 통계 데이터를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요."
      );
    } finally {
      setLoadingStats(false);
    }
  }, []);

  const fetchTickerStats = useCallback(async (range: AnalyticsDateRange) => {
    setLoadingTickers(true);
    setTickerError("");
    try {
      const res = await fetch(
        `/api/admin/stats?mode=tickers&range=${encodeURIComponent(range)}`,
        {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
        }
      );
      if (res.status === 401) {
        setAuthenticated(false);
        setTickerStats(null);
        return;
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const data = (await res.json()) as TickerDownloadStatsResponse;
      setTickerStats(data);
    } catch {
      setTickerError(
        "종목별 다운로드 통계를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요."
      );
    } finally {
      setLoadingTickers(false);
    }
  }, []);

  const fetchLogs = useCallback(
    async (
      range: AnalyticsDateRange,
      lang: DownloadLanguageFilter,
      q: string
    ) => {
      setLoadingLogs(true);
      setLogsError("");
      try {
        const sp = new URLSearchParams({
          mode: "logs",
          range,
          lang,
        });
        if (q) sp.set("q", q);
        const res = await fetch(`/api/admin/stats?${sp.toString()}`, {
          method: "GET",
          credentials: "same-origin",
          cache: "no-store",
        });
        if (res.status === 401) {
          setAuthenticated(false);
          setLogsData(null);
          return;
        }
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const data = (await res.json()) as FilteredDownloadLogsResponse;
        setLogsData(data);
      } catch {
        setLogsError(
          "다운로드 로그를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요."
        );
      } finally {
        setLoadingLogs(false);
      }
    },
    []
  );

  useEffect(() => {
    if (!authenticated) return;
    if (activeTab === "summary") {
      void fetchSummaryStats();
    } else if (activeTab === "tickers") {
      void fetchTickerStats(tickerRange);
    } else if (activeTab === "logs") {
      void fetchLogs(logRange, logLang, debouncedLogQuery);
    }
  }, [
    authenticated,
    activeTab,
    tickerRange,
    logRange,
    logLang,
    debouncedLogQuery,
    fetchSummaryStats,
    fetchTickerStats,
    fetchLogs,
  ]);

  const handleRefreshActive = () => {
    if (!authenticated) return;
    if (activeTab === "summary") {
      void fetchSummaryStats();
    } else if (activeTab === "tickers") {
      void fetchTickerStats(tickerRange);
    } else {
      void fetchLogs(logRange, logLang, debouncedLogQuery);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password.trim() || loggingIn) return;

    setLoggingIn(true);
    setLoginError("");
    try {
      const res = await fetch("/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        setLoginError(
          body.error || "관리자 비밀번호가 올바르지 않습니다."
        );
        return;
      }
      setPassword("");
      setAuthenticated(true);
    } catch {
      setLoginError("로그인 요청 중 네트워크 오류가 발생했습니다.");
    } finally {
      setLoggingIn(false);
    }
  };

  const handleLogout = async () => {
    try {
      await fetch("/api/admin/logout", { method: "POST" });
    } catch {
      // Ignore logout network error and clear local state.
    }
    setAuthenticated(false);
    setStats(null);
    setTickerStats(null);
    setLogsData(null);
  };

  const handleJumpToTickers = (range: AnalyticsDateRange) => {
    setTickerRange(range);
    setActiveTab("tickers");
  };

  const handleJumpToTickerLogs = (ticker: string) => {
    setLogRange(tickerRange);
    setLogLang("all");
    setLogQuery(ticker);
    setDebouncedLogQuery(ticker);
    setActiveTab("logs");
  };

  const trendSeries = useMemo(() => {
    if (!stats) return [];
    if (periodTab === "daily") {
      return stats.daily.map((row) => ({
        key: row.stat_date,
        label: row.stat_date.slice(5),
        uv: row.unique_visitors,
        pv: row.page_views,
        dl: row.excel_downloads,
        en: row.excel_downloads_en,
        ko: row.excel_downloads_ko,
      }));
    }
    return stats.monthly.map((row) => ({
      key: row.month,
      label: row.month.slice(2),
      uv: row.unique_visitors,
      pv: row.page_views,
      dl: row.excel_downloads,
      en: row.excel_downloads_en,
      ko: row.excel_downloads_ko,
    }));
  }, [stats, periodTab]);

  const trendMax = useMemo(() => {
    let maxVal = 1;
    for (const item of trendSeries) {
      if (item.uv > maxVal) maxVal = item.uv;
      if (item.dl > maxVal) maxVal = item.dl;
    }
    return maxVal;
  }, [trendSeries]);

  const filteredTickerItems = useMemo(() => {
    const raw = tickerStats?.items ?? [];
    const q = tickerQuery.trim().toLowerCase();

    const filtered = raw.filter((item) => {
      if (tickerLang === "en" && item.en <= 0) return false;
      if (tickerLang === "ko" && item.ko <= 0) return false;
      if (!q) return true;
      return (
        item.ticker.toLowerCase().includes(q) ||
        item.company.toLowerCase().includes(q) ||
        item.sector.toLowerCase().includes(q) ||
        translateSector(item.sector).toLowerCase().includes(q)
      );
    });

    const sorted = [...filtered];
    sorted.sort((a, b) => {
      if (tickerSort === "recent") {
        const ta = a.lastDownloadedAt ? Date.parse(a.lastDownloadedAt) : 0;
        const tb = b.lastDownloadedAt ? Date.parse(b.lastDownloadedAt) : 0;
        if (tb !== ta) return tb - ta;
        return b.count - a.count;
      }
      if (tickerSort === "unique") {
        if (b.uniqueDownloaders !== a.uniqueDownloaders) {
          return b.uniqueDownloaders - a.uniqueDownloaders;
        }
        return b.count - a.count;
      }
      if (tickerSort === "elapsed") {
        const ea = a.avgElapsedMs ?? -1;
        const eb = b.avgElapsedMs ?? -1;
        if (eb !== ea) return eb - ea;
        return b.count - a.count;
      }
      // default "count"
      if (b.count !== a.count) return b.count - a.count;
      return a.rank - b.rank;
    });

    return sorted;
  }, [tickerStats, tickerQuery, tickerLang, tickerSort]);

  const maxTickerCount = useMemo(() => {
    let m = 1;
    for (const item of filteredTickerItems) {
      if (item.count > m) m = item.count;
    }
    return m;
  }, [filteredTickerItems]);

  const handleDownloadCsv = (rows: TickerDownloadStatItem[]) => {
    const header = [
      "순위",
      "티커",
      "기업명",
      "섹터",
      "다운로드 수",
      "점유율(%)",
      "EN",
      "KO",
      "순다운로더(UV)",
      "평균 소요시간(초)",
      "최근 다운로드(KST)",
    ];
    const lines = [
      header.map(escapeCsvCell).join(","),
      ...rows.map((item, idx) =>
        [
          idx + 1,
          item.ticker,
          item.company,
          translateSector(item.sector) || item.sector,
          item.count,
          item.sharePct,
          item.en,
          item.ko,
          item.uniqueDownloaders,
          item.avgElapsedMs !== null
            ? (item.avgElapsedMs / 1000).toFixed(1)
            : "",
          formatKstDateTime(item.lastDownloadedAt),
        ]
          .map(escapeCsvCell)
          .join(",")
      ),
    ];

    const csvBody = `\uFEFF${lines.join("\r\n")}`;
    const blob = new Blob([csvBody], { type: "text/csv;charset=utf-8;" });
    const url = window.URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `us-screener-ticker-stats-${tickerRange}-${getClientKstDate()}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.URL.revokeObjectURL(url);
  };

  if (!authenticated) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50 px-4">
        <div className="w-full max-w-sm rounded-xl border border-slate-200 bg-white p-6 shadow-sm">
          <div className="mb-5 flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#e8f1fb] text-[#1d68b8]">
              <Lock className="h-4.5 w-4.5" />
            </div>
            <div>
              <h1 className="text-base font-bold text-slate-900">
                US Screener 관리자
              </h1>
              <p className="text-xs text-slate-500">
                방문자 및 엑셀 다운로드 통계
              </p>
            </div>
          </div>

          <form onSubmit={handleLogin} className="space-y-3.5">
            <div>
              <label
                htmlFor="admin-password"
                className="mb-1 block text-xs font-medium text-slate-700"
              >
                관리자 비밀번호
              </label>
              <input
                id="admin-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="비밀번호를 입력하세요"
                autoFocus
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#1d68b8] focus:outline-none focus:ring-2 focus:ring-[#1d68b8]/15"
              />
            </div>

            {loginError && (
              <p className="rounded-md bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
                {loginError}
              </p>
            )}

            <button
              type="submit"
              disabled={loggingIn || !password.trim()}
              className="w-full rounded-md bg-[#1d68b8] px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-[#175598] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {loggingIn ? "확인 중..." : "로그인"}
            </button>
          </form>

          <div className="mt-4 border-t border-slate-100 pt-3 text-center">
            <Link
              href="/"
              className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-800"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>스크리너 메인으로 돌아가기</span>
            </Link>
          </div>
        </div>
      </div>
    );
  }

  const today = stats?.today;
  const yesterday = stats?.yesterday;
  const total = stats?.total;
  const todayEnShare =
    today && today.excel_downloads > 0
      ? Math.round((today.excel_downloads_en / today.excel_downloads) * 100)
      : 0;
  const totalEnShare =
    total && total.excel_downloads > 0
      ? Math.round((total.excel_downloads_en / total.excel_downloads) * 100)
      : 0;

  const currentGeneratedAt =
    activeTab === "summary"
      ? stats?.generatedAt
      : activeTab === "tickers"
      ? tickerStats?.generatedAt
      : logsData?.generatedAt;
  const isAnyLoading =
    (activeTab === "summary" && loadingStats) ||
    (activeTab === "tickers" && loadingTickers) ||
    (activeTab === "logs" && loadingLogs);

  const top1Ticker = tickerStats?.items[0] ?? null;
  const tickerEnShare =
    tickerStats && tickerStats.totalDownloads > 0
      ? Math.round((tickerStats.totalEn / tickerStats.totalDownloads) * 100)
      : 0;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3.5 sm:px-6">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#e8f1fb] text-[#1d68b8]">
              <ShieldCheck className="h-4.5 w-4.5" />
            </div>
            <div>
              <h1 className="text-base font-bold text-slate-900 sm:text-lg">
                US Screener 관리자 통계
              </h1>
              <p className="text-xs text-slate-500 tabular-nums">
                {currentGeneratedAt
                  ? `기준 시각 (KST): ${formatKstDateTime(currentGeneratedAt)}`
                  : "데이터 로딩 중..."}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleRefreshActive}
              disabled={isAnyLoading}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${isAnyLoading ? "animate-spin" : ""}`}
              />
              <span>새로고침</span>
            </button>
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              <span>메인으로</span>
            </Link>
            <button
              type="button"
              onClick={handleLogout}
              className="inline-flex items-center gap-1.5 rounded-md border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-medium text-rose-700 transition-colors hover:bg-rose-100"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>로그아웃</span>
            </button>
          </div>
        </div>

        {/* 3-Tab Navigation Bar */}
        <div className="mx-auto flex max-w-7xl items-center gap-1 px-4 sm:px-6">
          <button
            type="button"
            onClick={() => setActiveTab("summary")}
            className={`inline-flex items-center gap-1.5 border-b-2 px-3.5 py-2.5 text-xs font-semibold transition-colors sm:text-sm ${
              activeTab === "summary"
                ? "border-[#1d68b8] text-[#1d68b8]"
                : "border-transparent text-slate-500 hover:text-slate-800"
            }`}
          >
            <BarChart3 className="h-4 w-4" />
            <span>전체 요약</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("tickers")}
            className={`inline-flex items-center gap-1.5 border-b-2 px-3.5 py-2.5 text-xs font-semibold transition-colors sm:text-sm ${
              activeTab === "tickers"
                ? "border-[#1d68b8] text-[#1d68b8]"
                : "border-transparent text-slate-500 hover:text-slate-800"
            }`}
          >
            <FileSpreadsheet className="h-4 w-4" />
            <span>종목별 통계</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("logs")}
            className={`inline-flex items-center gap-1.5 border-b-2 px-3.5 py-2.5 text-xs font-semibold transition-colors sm:text-sm ${
              activeTab === "logs"
                ? "border-[#1d68b8] text-[#1d68b8]"
                : "border-transparent text-slate-500 hover:text-slate-800"
            }`}
          >
            <History className="h-4 w-4" />
            <span>다운로드 로그</span>
          </button>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
        {/* ================= TAB 1: SUMMARY ================= */}
        {activeTab === "summary" && (
          <>
            {statsError && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-700">
                {statsError}
              </div>
            )}

            {stats && !stats.configured && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800">
                Supabase 환경변수(`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`)가
                설정되지 않아 0으로 표시되고 있습니다.
              </div>
            )}

            {/* 4 KPI Cards */}
            <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-500">
                    방문자 수 (UV)
                  </span>
                  <Users className="h-4 w-4 text-[#1d68b8]" />
                </div>
                <div className="mt-2 flex items-baseline justify-between gap-2">
                  <div>
                    <span className="mr-1.5 text-[11px] font-medium text-[#1d68b8]">
                      Today
                    </span>
                    <span className="text-2xl font-bold text-slate-900 tabular-nums">
                      {(today?.unique_visitors ?? 0).toLocaleString()}
                    </span>
                  </div>
                  {today && yesterday && (
                    <DeltaBadge
                      current={today.unique_visitors}
                      previous={yesterday.unique_visitors}
                    />
                  )}
                </div>
                <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-2.5 text-xs text-slate-500 tabular-nums">
                  <span>
                    Total (누적):{" "}
                    <strong className="font-semibold text-slate-800">
                      {(total?.unique_visitors ?? 0).toLocaleString()}
                    </strong>
                  </span>
                  <span>
                    PV {(today?.page_views ?? 0).toLocaleString()} /{" "}
                    {(total?.page_views ?? 0).toLocaleString()}
                  </span>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-500">
                    엑셀 다운로드
                  </span>
                  <Download className="h-4 w-4 text-emerald-600" />
                </div>
                <div className="mt-2 flex items-baseline justify-between gap-2">
                  <div>
                    <span className="mr-1.5 text-[11px] font-medium text-emerald-700">
                      Today
                    </span>
                    <span className="text-2xl font-bold text-slate-900 tabular-nums">
                      {(today?.excel_downloads ?? 0).toLocaleString()}
                    </span>
                  </div>
                  {today && yesterday && (
                    <DeltaBadge
                      current={today.excel_downloads}
                      previous={yesterday.excel_downloads}
                    />
                  )}
                </div>
                <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-2.5 text-xs text-slate-500 tabular-nums">
                  <span>
                    Total (누적):{" "}
                    <strong className="font-semibold text-slate-800">
                      {(total?.excel_downloads ?? 0).toLocaleString()}
                    </strong>
                  </span>
                  <span>
                    {total?.first_date ? `${total.first_date} ~` : "집계 대기"}
                  </span>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-500">
                    다운로드 전환율 (다운/UV)
                  </span>
                  <TrendingUp className="h-4 w-4 text-violet-600" />
                </div>
                <div className="mt-2 flex items-baseline gap-2">
                  <span className="text-[11px] font-medium text-violet-700">
                    Today
                  </span>
                  <span className="text-2xl font-bold text-slate-900 tabular-nums">
                    {formatPct(
                      today?.excel_downloads ?? 0,
                      today?.unique_visitors ?? 0
                    )}
                  </span>
                </div>
                <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-2.5 text-xs text-slate-500 tabular-nums">
                  <span>
                    Total (누적):{" "}
                    <strong className="font-semibold text-slate-800">
                      {formatPct(
                        total?.excel_downloads ?? 0,
                        total?.unique_visitors ?? 0
                      )}
                    </strong>
                  </span>
                  <span>방문자 대비 다운로드</span>
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-500">
                    언어 비중 (EN / KO)
                  </span>
                  <Globe className="h-4 w-4 text-amber-600" />
                </div>
                <div className="mt-2 space-y-1.5 text-xs tabular-nums">
                  <div className="flex items-center justify-between">
                    <span className="font-medium text-slate-600">Today</span>
                    <span>
                      EN{" "}
                      <strong className="text-[#1d68b8]">
                        {today?.excel_downloads_en ?? 0}
                      </strong>{" "}
                      / KO{" "}
                      <strong className="text-emerald-700">
                        {today?.excel_downloads_ko ?? 0}
                      </strong>
                    </span>
                  </div>
                  <div className="flex h-2 w-full overflow-hidden rounded-full bg-slate-100">
                    <div
                      className="bg-[#1d68b8] transition-all"
                      style={{
                        width: `${
                          today && today.excel_downloads > 0 ? todayEnShare : 50
                        }%`,
                      }}
                    />
                    <div
                      className="bg-emerald-500 transition-all"
                      style={{
                        width: `${
                          today && today.excel_downloads > 0
                            ? 100 - todayEnShare
                            : 50
                        }%`,
                      }}
                    />
                  </div>
                  <div className="flex items-center justify-between pt-1 text-slate-500">
                    <span>Total (누적)</span>
                    <span>
                      EN {total?.excel_downloads_en ?? 0} ({totalEnShare}%) · KO{" "}
                      {total?.excel_downloads_ko ?? 0} (
                      {total && total.excel_downloads > 0
                        ? 100 - totalEnShare
                        : 0}
                      %)
                    </span>
                  </div>
                </div>
              </div>
            </section>

            {/* Period Trend Card */}
            <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <BarChart3 className="h-4.5 w-4.5 text-[#1d68b8]" />
                  <h2 className="text-sm font-bold text-slate-900">
                    기간별 방문자 &amp; 엑셀 다운로드 추이
                  </h2>
                </div>

                <div className="flex items-center gap-3">
                  <div className="flex items-center gap-3 text-xs text-slate-600">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-xs bg-[#1d68b8]" />
                      방문자(UV)
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-xs bg-emerald-500" />
                      엑셀 다운로드
                    </span>
                  </div>

                  <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setPeriodTab("daily")}
                      className={`rounded-md px-3 py-1 font-medium transition-colors ${
                        periodTab === "daily"
                          ? "bg-white text-[#1d68b8] shadow-xs"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      일별 30일
                    </button>
                    <button
                      type="button"
                      onClick={() => setPeriodTab("monthly")}
                      className={`rounded-md px-3 py-1 font-medium transition-colors ${
                        periodTab === "monthly"
                          ? "bg-white text-[#1d68b8] shadow-xs"
                          : "text-slate-600 hover:text-slate-900"
                      }`}
                    >
                      월별 12개월
                    </button>
                  </div>
                </div>
              </div>

              <div className="mb-5 overflow-x-auto pb-1">
                <div className="flex h-44 min-w-[620px] items-end gap-1.5 rounded-lg border border-slate-100 bg-slate-50/70 px-3 pt-4 pb-2">
                  {trendSeries.map((item, idx) => {
                    const uvPct = Math.round((item.uv / trendMax) * 100);
                    const dlPct = Math.round((item.dl / trendMax) * 100);
                    const showTick =
                      periodTab === "monthly" ||
                      idx === 0 ||
                      idx === trendSeries.length - 1 ||
                      idx % 5 === 0;
                    return (
                      <div
                        key={item.key}
                        title={`${item.key}\nUV: ${item.uv.toLocaleString()} / PV: ${item.pv.toLocaleString()}\n다운로드: ${item.dl.toLocaleString()} (EN ${item.en} / KO ${item.ko})`}
                        className="group flex h-full flex-1 flex-col items-center justify-end gap-1"
                      >
                        <div className="flex h-32 w-full items-end justify-center gap-0.5">
                          <div
                            className="w-2.5 max-w-[45%] rounded-t bg-[#1d68b8] transition-all group-hover:bg-[#155294]"
                            style={{
                              height: `${item.uv > 0 ? Math.max(uvPct, 6) : 2}%`,
                              opacity: item.uv > 0 ? 1 : 0.15,
                            }}
                          />
                          <div
                            className="w-2.5 max-w-[45%] rounded-t bg-emerald-500 transition-all group-hover:bg-emerald-600"
                            style={{
                              height: `${item.dl > 0 ? Math.max(dlPct, 6) : 2}%`,
                              opacity: item.dl > 0 ? 1 : 0.15,
                            }}
                          />
                        </div>
                        <span className="h-4 text-[10px] text-slate-400 tabular-nums">
                          {showTick ? item.label : ""}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="max-h-72 overflow-auto rounded-lg border border-slate-200">
                <table className="w-full border-collapse text-right text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-slate-500">
                    <tr className="border-b border-slate-200">
                      <th className="px-3 py-2 text-left font-semibold">
                        {periodTab === "daily" ? "날짜 (KST)" : "월 (YYYY-MM)"}
                      </th>
                      <th className="px-3 py-2 font-semibold">방문자 (UV)</th>
                      <th className="px-3 py-2 font-semibold">페이지뷰 (PV)</th>
                      <th className="px-3 py-2 font-semibold">다운로드</th>
                      <th className="px-3 py-2 font-semibold">EN</th>
                      <th className="px-3 py-2 font-semibold">KO</th>
                      <th className="px-3 py-2 font-semibold">전환율</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 tabular-nums">
                    {[...trendSeries].reverse().map((row) => (
                      <tr key={row.key} className="hover:bg-slate-50/80">
                        <td className="px-3 py-1.5 text-left font-medium text-slate-700">
                          {row.key}
                        </td>
                        <td className="px-3 py-1.5 text-slate-900">
                          {row.uv.toLocaleString()}
                        </td>
                        <td className="px-3 py-1.5 text-slate-600">
                          {row.pv.toLocaleString()}
                        </td>
                        <td className="px-3 py-1.5 font-semibold text-emerald-700">
                          {row.dl.toLocaleString()}
                        </td>
                        <td className="px-3 py-1.5 text-[#1d68b8]">
                          {row.en.toLocaleString()}
                        </td>
                        <td className="px-3 py-1.5 text-slate-700">
                          {row.ko.toLocaleString()}
                        </td>
                        <td className="px-3 py-1.5 text-slate-500">
                          {formatPct(row.dl, row.uv)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            {/* Bottom 2 Cards: Today TOP 5 & Total TOP 5 */}
            <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              {[
                {
                  title: "오늘 인기 TOP 5",
                  items: (stats?.topTickersToday ?? []).slice(0, 5),
                  range: "today" as AnalyticsDateRange,
                },
                {
                  title: "전체 인기 TOP 5",
                  items: (stats?.topTickersTotal ?? []).slice(0, 5),
                  range: "all" as AnalyticsDateRange,
                },
              ].map((card) => (
                <div
                  key={card.title}
                  className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs"
                >
                  <div className="mb-4 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <FileSpreadsheet className="h-4.5 w-4.5 text-emerald-600" />
                      <h2 className="text-sm font-bold text-slate-900">
                        {card.title}
                      </h2>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleJumpToTickers(card.range)}
                      className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-semibold text-[#1d68b8] transition-colors hover:bg-[#f1f6fc]"
                    >
                      <span>종목별 통계 전체 보기</span>
                      <ArrowRight className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {card.items.length === 0 ? (
                    <div className="rounded-lg border border-dashed border-slate-200 py-8 text-center text-xs text-slate-400">
                      해당 기간 다운로드 기록이 없습니다.
                    </div>
                  ) : (
                    <div className="overflow-hidden rounded-lg border border-slate-200">
                      <table className="w-full border-collapse text-right text-xs">
                        <thead className="bg-slate-50 text-slate-500">
                          <tr className="border-b border-slate-200">
                            <th className="w-12 px-3 py-2 text-center font-semibold">
                              순위
                            </th>
                            <th className="px-3 py-2 text-left font-semibold">
                              티커 · 기업명
                            </th>
                            <th className="px-3 py-2 font-semibold">건수</th>
                            <th className="px-3 py-2 font-semibold">EN / KO</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 tabular-nums">
                          {card.items.map((item, idx) => (
                            <tr
                              key={item.ticker}
                              className="hover:bg-slate-50/80"
                            >
                              <td className="px-3 py-2 text-center font-medium text-slate-500">
                                {idx + 1}
                              </td>
                              <td className="px-3 py-2 text-left">
                                <div className="font-bold text-[#1d68b8]">
                                  {item.ticker}
                                </div>
                                {item.company && (
                                  <div className="max-w-[240px] truncate text-[11px] text-slate-500">
                                    {item.company}
                                  </div>
                                )}
                              </td>
                              <td className="px-3 py-2 font-semibold text-slate-900">
                                {item.count.toLocaleString()}
                              </td>
                              <td className="px-3 py-2 text-slate-600">
                                <span className="text-[#1d68b8]">{item.en}</span>{" "}
                                /{" "}
                                <span className="text-emerald-700">
                                  {item.ko}
                                </span>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              ))}
            </section>
          </>
        )}

        {/* ================= TAB 2: TICKER STATS ================= */}
        {activeTab === "tickers" && (
          <>
            {tickerError && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-700">
                {tickerError}
              </div>
            )}

            {/* Range Selector Bar */}
            <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-5 py-4 shadow-xs">
              <div className="flex flex-wrap items-center gap-3">
                <span className="text-xs font-bold text-slate-700">
                  조회 기간
                </span>
                <DateRangeButtons
                  value={tickerRange}
                  onChange={setTickerRange}
                />
                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-medium text-slate-600 tabular-nums">
                  {formatRangeBadge(
                    tickerRange,
                    tickerStats?.startDate,
                    tickerStats?.endDate
                  )}
                </span>
              </div>
            </section>

            {/* 4-Column Summary Banner */}
            <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
                <div className="text-xs font-semibold text-slate-500">
                  기간 총 다운로드
                </div>
                <div className="mt-1.5 text-2xl font-bold text-slate-900 tabular-nums">
                  {(tickerStats?.totalDownloads ?? 0).toLocaleString()}
                </div>
                <div className="mt-1 text-[11px] text-slate-500">
                  선택 기간 전체 엑셀 생성 건수
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
                <div className="text-xs font-semibold text-slate-500">
                  다운로드된 종목 수
                </div>
                <div className="mt-1.5 text-2xl font-bold text-[#1d68b8] tabular-nums">
                  {(tickerStats?.uniqueTickers ?? 0).toLocaleString()}
                </div>
                <div className="mt-1 text-[11px] text-slate-500">
                  상위 최대 200개 티커 기준
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
                <div className="text-xs font-semibold text-slate-500">
                  EN / KO 비율
                </div>
                <div className="mt-1.5 text-lg font-bold text-slate-900 tabular-nums">
                  <span className="text-[#1d68b8]">
                    EN {(tickerStats?.totalEn ?? 0).toLocaleString()} (
                    {tickerEnShare}%)
                  </span>
                  <span className="mx-1.5 text-slate-300">/</span>
                  <span className="text-emerald-700">
                    KO {(tickerStats?.totalKo ?? 0).toLocaleString()} (
                    {tickerStats && tickerStats.totalDownloads > 0
                      ? 100 - tickerEnShare
                      : 0}
                    %)
                  </span>
                </div>
                <div className="mt-2 flex h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="bg-[#1d68b8]"
                    style={{
                      width: `${
                        tickerStats && tickerStats.totalDownloads > 0
                          ? tickerEnShare
                          : 50
                      }%`,
                    }}
                  />
                  <div
                    className="bg-emerald-500"
                    style={{
                      width: `${
                        tickerStats && tickerStats.totalDownloads > 0
                          ? 100 - tickerEnShare
                          : 50
                      }%`,
                    }}
                  />
                </div>
              </div>

              <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-xs">
                <div className="text-xs font-semibold text-slate-500">
                  기간 1위 종목
                </div>
                {top1Ticker ? (
                  <>
                    <div className="mt-1.5 flex items-baseline gap-2">
                      <span className="text-xl font-bold text-[#1d68b8]">
                        {top1Ticker.ticker}
                      </span>
                      <span className="text-sm font-semibold text-slate-800 tabular-nums">
                        {top1Ticker.count.toLocaleString()}회 ({top1Ticker.sharePct}
                        %)
                      </span>
                    </div>
                    <div className="mt-1 truncate text-[11px] text-slate-500">
                      {top1Ticker.company || "-"}
                    </div>
                  </>
                ) : (
                  <div className="mt-2 text-lg font-semibold text-slate-400">
                    -
                  </div>
                )}
              </div>
            </section>

            {/* Toolbar + Table Card */}
            <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <div className="relative w-64">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={tickerQuery}
                      onChange={(e) => setTickerQuery(e.target.value)}
                      placeholder="티커·기업명·섹터 검색..."
                      className="w-full rounded-md border border-slate-300 bg-white py-1.5 pr-8 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#1d68b8] focus:outline-none focus:ring-2 focus:ring-[#1d68b8]/15"
                    />
                    {tickerQuery && (
                      <button
                        type="button"
                        onClick={() => setTickerQuery("")}
                        aria-label="검색어 지우기"
                        className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>

                  <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
                    {[
                      { key: "all" as DownloadLanguageFilter, label: "전체" },
                      {
                        key: "en" as DownloadLanguageFilter,
                        label: "영문(EN)",
                      },
                      {
                        key: "ko" as DownloadLanguageFilter,
                        label: "한글(KO)",
                      },
                    ].map((opt) => (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => setTickerLang(opt.key)}
                        className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                          tickerLang === opt.key
                            ? "bg-white text-[#1d68b8] shadow-xs"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  <div className="inline-flex items-center gap-1.5 text-xs">
                    <ListFilter className="h-3.5 w-3.5 text-slate-400" />
                    <select
                      aria-label="정렬 기준"
                      value={tickerSort}
                      onChange={(e) =>
                        setTickerSort(e.target.value as TickerSortKey)
                      }
                      className="rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 focus:border-[#1d68b8] focus:outline-none"
                    >
                      <option value="count">다운로드 많은순</option>
                      <option value="recent">최근 다운로드순</option>
                      <option value="unique">순다운로더순</option>
                      <option value="elapsed">평균 소요시간순</option>
                    </select>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  <span className="text-xs text-slate-500 tabular-nums">
                    표시 {filteredTickerItems.length.toLocaleString()}종목
                  </span>
                  <button
                    type="button"
                    disabled={filteredTickerItems.length === 0}
                    onClick={() => handleDownloadCsv(filteredTickerItems)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700 transition-colors hover:bg-emerald-100 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>CSV 다운로드</span>
                  </button>
                </div>
              </div>

              {loadingTickers && !tickerStats ? (
                <div className="py-12 text-center text-xs text-slate-400">
                  종목별 통계를 불러오는 중입니다...
                </div>
              ) : filteredTickerItems.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-200 py-12 text-center text-xs text-slate-400">
                  선택한 기간 또는 검색 조건에 해당하는 다운로드 기록이
                  없습니다.
                </div>
              ) : (
                <div className="max-h-[560px] overflow-auto rounded-lg border border-slate-200">
                  <table className="w-full border-collapse text-right text-xs">
                    <thead className="sticky top-0 z-10 bg-slate-50 text-slate-500">
                      <tr className="border-b border-slate-200">
                        <th className="w-12 px-3 py-2.5 text-center font-semibold">
                          순위
                        </th>
                        <th className="px-3 py-2.5 text-left font-semibold">
                          티커
                        </th>
                        <th className="px-3 py-2.5 text-left font-semibold">
                          기업명 / 섹터
                        </th>
                        <th className="min-w-[160px] px-3 py-2.5 font-semibold">
                          다운로드 수 (점유율)
                        </th>
                        <th className="px-3 py-2.5 font-semibold">EN / KO</th>
                        <th className="px-3 py-2.5 font-semibold">
                          순이용자(UV)
                        </th>
                        <th className="px-3 py-2.5 font-semibold">
                          평균 소요시간
                        </th>
                        <th className="px-3 py-2.5 font-semibold">
                          최근 다운로드(KST)
                        </th>
                        <th className="w-20 px-3 py-2.5 text-center font-semibold">
                          액션
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 tabular-nums">
                      {filteredTickerItems.map((item, idx) => {
                        const barWidthPct = Math.max(
                          4,
                          Math.round((item.count / maxTickerCount) * 100)
                        );
                        const sectorLabel =
                          translateSector(item.sector) || item.sector || "-";
                        return (
                          <tr
                            key={item.ticker}
                            className="hover:bg-slate-50/80"
                          >
                            <td className="px-3 py-2 text-center font-medium text-slate-500">
                              {idx + 1}
                            </td>
                            <td className="px-3 py-2 text-left font-bold text-[#1d68b8]">
                              {item.ticker}
                            </td>
                            <td className="px-3 py-2 text-left">
                              <div className="max-w-[260px] truncate font-medium text-slate-800">
                                {item.company || "-"}
                              </div>
                              <div className="text-[11px] text-slate-400">
                                {sectorLabel}
                              </div>
                            </td>
                            <td className="px-3 py-2">
                              <div className="flex items-center justify-end gap-2">
                                <div className="h-1.5 w-20 overflow-hidden rounded-full bg-slate-100">
                                  <div
                                    className="h-full rounded-full bg-[#1d68b8]"
                                    style={{ width: `${barWidthPct}%` }}
                                  />
                                </div>
                                <span className="font-semibold text-slate-900">
                                  {item.count.toLocaleString()}
                                </span>
                                <span className="text-[11px] text-slate-400">
                                  ({item.sharePct}%)
                                </span>
                              </div>
                            </td>
                            <td className="px-3 py-2">
                              <span className="font-medium text-[#1d68b8]">
                                {item.en}
                              </span>{" "}
                              /{" "}
                              <span className="font-medium text-emerald-700">
                                {item.ko}
                              </span>
                            </td>
                            <td className="px-3 py-2 text-slate-700">
                              {item.uniqueDownloaders.toLocaleString()}
                            </td>
                            <td className="px-3 py-2 text-slate-600">
                              {item.avgElapsedMs !== null
                                ? `${(item.avgElapsedMs / 1000).toFixed(1)}s`
                                : "-"}
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap text-slate-500">
                              {formatKstDateTime(item.lastDownloadedAt)}
                            </td>
                            <td className="px-3 py-2 text-center">
                              <button
                                type="button"
                                onClick={() =>
                                  handleJumpToTickerLogs(item.ticker)
                                }
                                className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 transition-colors hover:border-[#1d68b8]/40 hover:bg-[#f1f6fc] hover:text-[#1d68b8]"
                              >
                                <History className="h-3 w-3" />
                                <span>로그</span>
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </>
        )}

        {/* ================= TAB 3: DOWNLOAD LOGS ================= */}
        {activeTab === "logs" && (
          <>
            {logsError && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-medium text-rose-700">
                {logsError}
              </div>
            )}

            <section className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <DateRangeButtons value={logRange} onChange={setLogRange} />

                  <div className="relative w-64">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={logQuery}
                      onChange={(e) => setLogQuery(e.target.value)}
                      placeholder="티커 또는 기업명 검색..."
                      className="w-full rounded-md border border-slate-300 bg-white py-1.5 pr-8 pl-8 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#1d68b8] focus:outline-none focus:ring-2 focus:ring-[#1d68b8]/15"
                    />
                    {logQuery && (
                      <button
                        type="button"
                        onClick={() => {
                          setLogQuery("");
                          setDebouncedLogQuery("");
                        }}
                        aria-label="검색어 지우기"
                        className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    )}
                  </div>

                  <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
                    {[
                      { key: "all" as DownloadLanguageFilter, label: "전체" },
                      { key: "en" as DownloadLanguageFilter, label: "EN" },
                      { key: "ko" as DownloadLanguageFilter, label: "KO" },
                    ].map((opt) => (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => setLogLang(opt.key)}
                        className={`rounded-md px-2.5 py-1 font-medium transition-colors ${
                          logLang === opt.key
                            ? "bg-white text-[#1d68b8] shadow-xs"
                            : "text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>

                  {(logRange !== "7d" || logLang !== "all" || logQuery) && (
                    <button
                      type="button"
                      onClick={() => {
                        setLogRange("7d");
                        setLogLang("all");
                        setLogQuery("");
                        setDebouncedLogQuery("");
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-100"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>필터 초기화</span>
                    </button>
                  )}
                </div>

                <span className="text-xs text-slate-500 tabular-nums">
                  {formatRangeBadge(
                    logRange,
                    logsData?.startDate,
                    logsData?.endDate
                  )}{" "}
                  · 최근 최대 100건 ({(logsData?.items.length ?? 0).toLocaleString()}
                  건)
                </span>
              </div>

              {loadingLogs && !logsData ? (
                <div className="py-12 text-center text-xs text-slate-400">
                  다운로드 로그를 불러오는 중입니다...
                </div>
              ) : !logsData || logsData.items.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-200 py-12 text-center text-xs text-slate-400">
                  선택한 조건에 해당하는 다운로드 로그가 없습니다.
                </div>
              ) : (
                <div className="max-h-[600px] overflow-auto rounded-lg border border-slate-200">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead className="sticky top-0 z-10 bg-slate-50 text-slate-500">
                      <tr className="border-b border-slate-200">
                        <th className="px-3 py-2.5 font-semibold">
                          한국시각 (KST)
                        </th>
                        <th className="px-3 py-2.5 font-semibold">티커</th>
                        <th className="px-3 py-2.5 font-semibold">기업명</th>
                        <th className="px-3 py-2.5 text-center font-semibold">
                          언어
                        </th>
                        <th className="px-3 py-2.5 text-right font-semibold">
                          생성시간
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 tabular-nums">
                      {logsData.items.map((item) => {
                        const sec =
                          item.elapsed_ms !== null
                            ? item.elapsed_ms / 1000
                            : null;
                        const speedClass =
                          sec === null
                            ? "text-slate-400"
                            : sec > 30
                            ? "font-bold text-rose-600"
                            : sec > 15
                            ? "font-semibold text-amber-600"
                            : "text-slate-600";

                        return (
                          <tr key={item.id} className="hover:bg-slate-50/80">
                            <td className="px-3 py-2 whitespace-nowrap text-slate-600">
                              {formatKstDateTime(item.created_at)}
                            </td>
                            <td className="px-3 py-2 font-bold text-[#1d68b8]">
                              {item.ticker}
                            </td>
                            <td className="max-w-[320px] truncate px-3 py-2 text-slate-700">
                              {item.company || "-"}
                            </td>
                            <td className="px-3 py-2 text-center">
                              <span
                                className={`inline-flex rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                                  item.language === "ko"
                                    ? "bg-emerald-50 text-emerald-700"
                                    : "bg-[#e8f1fb] text-[#1d68b8]"
                                }`}
                              >
                                {item.language}
                              </span>
                            </td>
                            <td className={`px-3 py-2 text-right ${speedClass}`}>
                              {sec !== null ? `${sec.toFixed(1)}s` : "-"}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </>
        )}
      </main>
    </div>
  );
}
