"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  ArrowDownRight,
  ArrowLeft,
  ArrowUpRight,
  BarChart3,
  Download,
  FileSpreadsheet,
  Globe,
  Lock,
  LogOut,
  RefreshCw,
  ShieldCheck,
  TrendingUp,
  Users,
} from "lucide-react";
import type { AnalyticsSummary } from "@/lib/analytics";

interface AdminDashboardProps {
  initialAuthenticated: boolean;
}

function formatPct(num: number, den: number): string {
  if (!den || den <= 0) return "0.0%";
  return `${((num / den) * 100).toFixed(1)}%`;
}

function formatKstDateTime(iso: string): string {
  try {
    return new Intl.DateTimeFormat("ko-KR", {
      timeZone: "Asia/Seoul",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(new Date(iso));
  } catch {
    return iso;
  }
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

export default function AdminDashboard({
  initialAuthenticated,
}: AdminDashboardProps) {
  const [authenticated, setAuthenticated] = useState(initialAuthenticated);
  const [password, setPassword] = useState("");
  const [loginError, setLoginError] = useState("");
  const [loggingIn, setLoggingIn] = useState(false);

  const [stats, setStats] = useState<AnalyticsSummary | null>(null);
  const [loadingStats, setLoadingStats] = useState(initialAuthenticated);
  const [statsError, setStatsError] = useState("");

  const [periodTab, setPeriodTab] = useState<"daily" | "monthly">("daily");
  const [tickerTab, setTickerTab] = useState<"today" | "total">("today");

  const fetchStats = useCallback(async () => {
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
      setStatsError("통계 데이터를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.");
    } finally {
      setLoadingStats(false);
    }
  }, []);

  useEffect(() => {
    if (authenticated) {
      void fetchStats();
    }
  }, [authenticated, fetchStats]);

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
  };

  const trendSeries = useMemo(() => {
    if (!stats) return [];
    if (periodTab === "daily") {
      return stats.daily.map((row) => ({
        key: row.stat_date,
        label: row.stat_date.slice(5), // MM-DD
        uv: row.unique_visitors,
        pv: row.page_views,
        dl: row.excel_downloads,
        en: row.excel_downloads_en,
        ko: row.excel_downloads_ko,
      }));
    }
    return stats.monthly.map((row) => ({
      key: row.month,
      label: row.month.slice(2), // YY-MM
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

  const activeTickers = useMemo(() => {
    if (!stats) return [];
    return tickerTab === "today"
      ? stats.topTickersToday
      : stats.topTickersTotal;
  }, [stats, tickerTab]);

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
                {stats
                  ? `기준 시각 (KST): ${formatKstDateTime(stats.generatedAt)}`
                  : "데이터 로딩 중..."}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void fetchStats()}
              disabled={loadingStats}
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-50"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${loadingStats ? "animate-spin" : ""}`}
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
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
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
          {/* 1. UV */}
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

          {/* 2. Excel Downloads */}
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

          {/* 3. Conversion Rate */}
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

          {/* 4. Language Share */}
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
                  {total && total.excel_downloads > 0 ? 100 - totalEnShare : 0}%)
                </span>
              </div>
            </div>
          </div>
        </section>

        {/* Period Trend Section */}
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

          {/* Responsive Bar Chart */}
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

          {/* Detailed Period Table */}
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

        {/* Bottom Grid: Top Tickers + Recent Logs */}
        <section className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {/* Popular Tickers */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <FileSpreadsheet className="h-4.5 w-4.5 text-emerald-600" />
                <h2 className="text-sm font-bold text-slate-900">
                  인기 다운로드 종목
                </h2>
              </div>
              <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setTickerTab("today")}
                  className={`rounded-md px-3 py-1 font-medium transition-colors ${
                    tickerTab === "today"
                      ? "bg-white text-[#1d68b8] shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  Today TOP 10
                </button>
                <button
                  type="button"
                  onClick={() => setTickerTab("total")}
                  className={`rounded-md px-3 py-1 font-medium transition-colors ${
                    tickerTab === "total"
                      ? "bg-white text-[#1d68b8] shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  Total TOP 20
                </button>
              </div>
            </div>

            {activeTickers.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-200 py-10 text-center text-xs text-slate-400">
                아직 기록된 다운로드 종목이 없습니다.
              </div>
            ) : (
              <div className="max-h-80 overflow-auto rounded-lg border border-slate-200">
                <table className="w-full border-collapse text-right text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-slate-500">
                    <tr className="border-b border-slate-200">
                      <th className="px-3 py-2 text-center font-semibold">
                        순위
                      </th>
                      <th className="px-3 py-2 text-left font-semibold">
                        티커
                      </th>
                      <th className="px-3 py-2 font-semibold">총 건수</th>
                      <th className="px-3 py-2 font-semibold">EN</th>
                      <th className="px-3 py-2 font-semibold">KO</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 tabular-nums">
                    {activeTickers.map((item, idx) => (
                      <tr key={item.ticker} className="hover:bg-slate-50/80">
                        <td className="px-3 py-2 text-center text-slate-500">
                          {idx + 1}
                        </td>
                        <td className="px-3 py-2 text-left font-bold text-[#1d68b8]">
                          {item.ticker}
                        </td>
                        <td className="px-3 py-2 font-semibold text-slate-900">
                          {item.count.toLocaleString()}
                        </td>
                        <td className="px-3 py-2 text-slate-600">
                          {item.en.toLocaleString()}
                        </td>
                        <td className="px-3 py-2 text-slate-600">
                          {item.ko.toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Recent 50 Downloads */}
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs">
            <div className="mb-4 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Download className="h-4.5 w-4.5 text-[#1d68b8]" />
                <h2 className="text-sm font-bold text-slate-900">
                  최근 엑셀 다운로드 로그 (최근 50건)
                </h2>
              </div>
            </div>

            {!stats || stats.recentDownloads.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-200 py-10 text-center text-xs text-slate-400">
                아직 기록된 다운로드 이력이 없습니다.
              </div>
            ) : (
              <div className="max-h-80 overflow-auto rounded-lg border border-slate-200">
                <table className="w-full border-collapse text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-slate-500">
                    <tr className="border-b border-slate-200">
                      <th className="px-3 py-2 font-semibold">시각 (KST)</th>
                      <th className="px-3 py-2 font-semibold">티커</th>
                      <th className="px-3 py-2 text-center font-semibold">
                        언어
                      </th>
                      <th className="px-3 py-2 text-right font-semibold">
                        생성 시간
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 tabular-nums">
                    {stats.recentDownloads.map((item) => (
                      <tr key={item.id} className="hover:bg-slate-50/80">
                        <td className="px-3 py-2 text-slate-600">
                          {formatKstDateTime(item.created_at)}
                        </td>
                        <td className="px-3 py-2 font-bold text-slate-900">
                          {item.ticker}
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
                        <td className="px-3 py-2 text-right text-slate-500">
                          {item.elapsed_ms !== null
                            ? `${(item.elapsed_ms / 1000).toFixed(1)}s`
                            : "-"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
