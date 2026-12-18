import crypto from "crypto";
import fs from "fs";
import path from "path";
import type { NextRequest } from "next/server";
import { isAdminRequest } from "./adminAuth";

export interface DailyStatRow {
  stat_date: string;
  unique_visitors: number;
  page_views: number;
  excel_downloads: number;
  excel_downloads_en: number;
  excel_downloads_ko: number;
}

export interface MonthlyStatRow {
  month: string;
  unique_visitors: number;
  page_views: number;
  excel_downloads: number;
  excel_downloads_en: number;
  excel_downloads_ko: number;
}

export interface TickerStatRow {
  ticker: string;
  company?: string;
  sector?: string;
  count: number;
  en: number;
  ko: number;
}

export type AnalyticsDateRange = "today" | "7d" | "30d" | "all";
export type DownloadLanguageFilter = "all" | "en" | "ko";

export interface StockMeta {
  company: string;
  sector: string;
  industry: string;
  marketCap: number | null;
}

export interface TickerDownloadStatItem {
  rank: number;
  ticker: string;
  company: string;
  sector: string;
  marketCap: number | null;
  count: number;
  en: number;
  ko: number;
  sharePct: number;
  uniqueDownloaders: number;
  avgElapsedMs: number | null;
  lastDownloadedAt: string | null;
}

export interface TickerDownloadStatsResponse {
  configured: boolean;
  range: AnalyticsDateRange;
  startDate: string | null;
  endDate: string | null;
  totalDownloads: number;
  totalEn: number;
  totalKo: number;
  uniqueTickers: number;
  items: TickerDownloadStatItem[];
  generatedAt: string;
}

export interface FilteredDownloadLogItem {
  id: number;
  created_at: string;
  stat_date: string;
  ticker: string;
  company: string;
  sector: string;
  language: "en" | "ko";
  elapsed_ms: number | null;
}

export interface FilteredDownloadLogsResponse {
  configured: boolean;
  range: AnalyticsDateRange;
  startDate: string | null;
  endDate: string | null;
  lang: DownloadLanguageFilter;
  q: string;
  items: FilteredDownloadLogItem[];
  generatedAt: string;
}

export interface DownloadEventRow {
  id: number;
  created_at: string;
  ticker: string;
  language: "en" | "ko";
  elapsed_ms: number | null;
}

export interface AnalyticsBadgeSummary {
  configured: boolean;
  today: DailyStatRow;
  total: {
    unique_visitors: number;
    page_views: number;
    excel_downloads: number;
    excel_downloads_en: number;
    excel_downloads_ko: number;
    first_date: string | null;
  };
}

export interface AnalyticsSummary extends AnalyticsBadgeSummary {
  yesterday: DailyStatRow;
  daily: DailyStatRow[];
  monthly: MonthlyStatRow[];
  topTickersToday: TickerStatRow[];
  topTickersTotal: TickerStatRow[];
  recentDownloads: DownloadEventRow[];
  generatedAt: string;
}

export interface TrackingContext {
  statDate: string;
  visitorHash: string;
}

const BOT_UA_REGEX =
  /bot|crawl|spider|slurp|yeti|lighthouse|headless|curl|wget|python|scrapy|httpclient|postman|insomnia|uptime|pingdom|facebookexternalhit|twitterbot|slackbot|discordbot|whatsapp/i;

interface StockMetaCacheEntry {
  loadedAt: number;
  map: Map<string, StockMeta>;
}

const STOCK_META_TTL_MS = 10 * 60 * 1000;
let stockMetaCache: StockMetaCacheEntry | null = null;

/**
 * Loads stock metadata (company, sector, industry, marketCap) from revenue_screener.json with in-memory cache.
 */
export function getStockMetaMap(): Map<string, StockMeta> {
  const now = Date.now();
  if (stockMetaCache && now - stockMetaCache.loadedAt < STOCK_META_TTL_MS) {
    return stockMetaCache.map;
  }

  const map = new Map<string, StockMeta>();
  try {
    const filePath = path.join(
      process.cwd(),
      "public",
      "data",
      "revenue_screener.json"
    );
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw) as {
      stocks?: Array<{
        ticker?: unknown;
        company?: unknown;
        sector?: unknown;
        industry?: unknown;
        marketCap?: unknown;
      }>;
    };
    const stocks = Array.isArray(parsed?.stocks) ? parsed.stocks : [];
    for (const s of stocks) {
      const ticker =
        typeof s?.ticker === "string" ? s.ticker.trim().toUpperCase() : "";
      if (!ticker) continue;
      map.set(ticker, {
        company: typeof s.company === "string" ? s.company.trim() : "",
        sector: typeof s.sector === "string" ? s.sector.trim() : "",
        industry: typeof s.industry === "string" ? s.industry.trim() : "",
        marketCap:
          typeof s.marketCap === "number" && Number.isFinite(s.marketCap)
            ? s.marketCap
            : null,
      });
    }
  } catch {
    // Gracefully return empty metadata map if JSON cannot be read.
  }

  stockMetaCache = { loadedAt: now, map };
  return map;
}

export function normalizeDateRange(
  input: string | null | undefined,
  fallback: AnalyticsDateRange = "7d"
): AnalyticsDateRange {
  const val = (input || "").trim().toLowerCase();
  if (val === "today" || val === "7d" || val === "30d" || val === "all") {
    return val;
  }
  return fallback;
}

export function normalizeLanguageFilter(
  input: string | null | undefined,
  fallback: DownloadLanguageFilter = "all"
): DownloadLanguageFilter {
  const val = (input || "").trim().toLowerCase();
  if (val === "all" || val === "en" || val === "ko") {
    return val;
  }
  return fallback;
}

/**
 * Resolves KST (Asia/Seoul) inclusive date bounds for today | 7d | 30d | all.
 */
export function resolveKstDateRange(range: AnalyticsDateRange): {
  startDate: string | null;
  endDate: string | null;
} {
  const todayStr = getKstDateString();
  switch (range) {
    case "today":
      return { startDate: todayStr, endDate: todayStr };
    case "7d":
      return { startDate: shiftDateString(todayStr, -6), endDate: todayStr };
    case "30d":
      return { startDate: shiftDateString(todayStr, -29), endDate: todayStr };
    case "all":
      return { startDate: null, endDate: null };
  }
}

function getSupabaseConfig(): { url: string; key: string } | null {
  const url = (process.env.SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!url || !key) return null;
  return { url, key };
}

function buildSupabaseHeaders(key: string): Record<string, string> {
  const headers: Record<string, string> = {
    apikey: key,
    "Content-Type": "application/json",
  };
  if (key.startsWith("eyJ")) {
    headers.Authorization = `Bearer ${key}`;
  }
  return headers;
}

/**
 * Returns the current date string (YYYY-MM-DD) in KST (Asia/Seoul).
 */
export function getKstDateString(date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Seoul",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

function shiftDateString(dateStr: string, daysDelta: number): string {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + daysDelta));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

function getRecentDateStrings(todayStr: string, count: number): string[] {
  const result: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    result.push(shiftDateString(todayStr, -i));
  }
  return result;
}

function getRecentMonthStrings(todayStr: string, count: number): string[] {
  const [year, month] = todayStr.split("-").map(Number);
  const result: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const dt = new Date(Date.UTC(year, month - 1 - i, 1));
    const yy = dt.getUTCFullYear();
    const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
    result.push(`${yy}-${mm}`);
  }
  return result;
}

function emptyDailyRow(statDate: string): DailyStatRow {
  return {
    stat_date: statDate,
    unique_visitors: 0,
    page_views: 0,
    excel_downloads: 0,
    excel_downloads_en: 0,
    excel_downloads_ko: 0,
  };
}

function extractClientIp(req: Request): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = req.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  return "unknown";
}

function isLocalHostname(value: string): boolean {
  const lower = value.toLowerCase();
  return (
    lower.includes("localhost") ||
    lower.includes("127.0.0.1") ||
    lower.includes("::1")
  );
}

/**
 * Extracts anonymized daily visitor context unless request belongs to admin, localhost, or a bot.
 */
export function extractTrackingContext(
  req: NextRequest | Request
): TrackingContext | null {
  if (isAdminRequest(req)) return null;

  const ua = (req.headers.get("user-agent") || "").trim();
  if (!ua || BOT_UA_REGEX.test(ua)) return null;

  const forceTrack = req.headers.get("x-force-track") === "1";
  const ip = extractClientIp(req);
  if (!forceTrack) {
    const host =
      req.headers.get("x-forwarded-host") || req.headers.get("host") || "";
    if (isLocalHostname(host) || isLocalHostname(ip)) {
      return null;
    }
  }

  const statDate = getKstDateString();
  const salt = (process.env.ADMIN_SECRET || "").trim() || "us-screener";
  const visitorHash = crypto
    .createHash("sha256")
    .update(`${ip}|${ua}|${statDate}|${salt}`, "utf8")
    .digest("hex");

  return { statDate, visitorHash };
}

async function callSupabaseRpc<T>(
  fnName: string,
  params: Record<string, unknown>,
  timeoutMs: number
): Promise<T | null> {
  const cfg = getSupabaseConfig();
  if (!cfg) return null;

  const res = await fetch(`${cfg.url}/rest/v1/rpc/${fnName}`, {
    method: "POST",
    headers: buildSupabaseHeaders(cfg.key),
    body: JSON.stringify(params),
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!res.ok) {
    throw new Error(`Supabase RPC ${fnName} failed with HTTP ${res.status}`);
  }

  const text = await res.text();
  if (!text) return null;
  return JSON.parse(text) as T;
}

/**
 * Records a page visit via Supabase atomic RPC, swallowing failures so site UX is never impacted.
 */
export async function recordSiteVisit(
  req: NextRequest | Request
): Promise<void> {
  const ctx = extractTrackingContext(req);
  if (!ctx) return;

  try {
    await callSupabaseRpc(
      "record_site_visit",
      {
        p_stat_date: ctx.statDate,
        p_visitor_hash: ctx.visitorHash,
      },
      1500
    );
  } catch {
    // Analytics must never interrupt page usage.
  }
}

/**
 * Records a completed Excel download using a pre-extracted tracking context.
 */
export async function recordExcelDownloadContext(
  ctx: TrackingContext | null,
  ticker: string,
  language: "en" | "ko",
  elapsedMs: number
): Promise<void> {
  if (!ctx) return;

  try {
    await callSupabaseRpc(
      "record_excel_download",
      {
        p_stat_date: ctx.statDate,
        p_ticker: ticker.toUpperCase(),
        p_language: language,
        p_visitor_hash: ctx.visitorHash,
        p_elapsed_ms: Math.max(0, Math.round(elapsedMs)),
      },
      1200
    );
  } catch {
    // Analytics must never interrupt Excel download.
  }
}

async function fetchAllDailyStats(cfg: {
  url: string;
  key: string;
}): Promise<DailyStatRow[]> {
  const rows: DailyStatRow[] = [];
  const pageSize = 1000;
  let offset = 0;

  while (true) {
    const endpoint = `${cfg.url}/rest/v1/daily_stats?select=stat_date,unique_visitors,page_views,excel_downloads,excel_downloads_en,excel_downloads_ko&order=stat_date.asc&limit=${pageSize}&offset=${offset}`;
    const res = await fetch(endpoint, {
      method: "GET",
      headers: buildSupabaseHeaders(cfg.key),
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      throw new Error(`Failed reading daily_stats: HTTP ${res.status}`);
    }
    const batch = (await res.json()) as DailyStatRow[];
    rows.push(...batch);
    if (batch.length < pageSize) break;
    offset += pageSize;
  }

  return rows;
}

function summarizeDailyStats(rows: DailyStatRow[], todayStr: string) {
  const byDate = new Map<string, DailyStatRow>();
  let totalUv = 0;
  let totalPv = 0;
  let totalDl = 0;
  let totalDlEn = 0;
  let totalDlKo = 0;
  let firstDate: string | null = null;

  for (const row of rows) {
    const normalized: DailyStatRow = {
      stat_date: row.stat_date,
      unique_visitors: Number(row.unique_visitors) || 0,
      page_views: Number(row.page_views) || 0,
      excel_downloads: Number(row.excel_downloads) || 0,
      excel_downloads_en: Number(row.excel_downloads_en) || 0,
      excel_downloads_ko: Number(row.excel_downloads_ko) || 0,
    };
    byDate.set(normalized.stat_date, normalized);
    totalUv += normalized.unique_visitors;
    totalPv += normalized.page_views;
    totalDl += normalized.excel_downloads;
    totalDlEn += normalized.excel_downloads_en;
    totalDlKo += normalized.excel_downloads_ko;
    if (!firstDate || normalized.stat_date < firstDate) {
      firstDate = normalized.stat_date;
    }
  }

  return {
    byDate,
    today: byDate.get(todayStr) ?? emptyDailyRow(todayStr),
    total: {
      unique_visitors: totalUv,
      page_views: totalPv,
      excel_downloads: totalDl,
      excel_downloads_en: totalDlEn,
      excel_downloads_ko: totalDlKo,
      first_date: firstDate,
    },
  };
}

/**
 * Returns lightweight Today/Total summary for the admin secret badge.
 */
export async function getAnalyticsBadgeSummary(): Promise<AnalyticsBadgeSummary> {
  const todayStr = getKstDateString();
  const cfg = getSupabaseConfig();
  if (!cfg) {
    return {
      configured: false,
      today: emptyDailyRow(todayStr),
      total: {
        unique_visitors: 0,
        page_views: 0,
        excel_downloads: 0,
        excel_downloads_en: 0,
        excel_downloads_ko: 0,
        first_date: null,
      },
    };
  }

  const rows = await fetchAllDailyStats(cfg);
  const { today, total } = summarizeDailyStats(rows, todayStr);
  return { configured: true, today, total };
}

/**
 * Returns full Today/Total analytics, 30-day & 12-month trends, top tickers, and recent download logs.
 */
export async function getAnalyticsSummary(): Promise<AnalyticsSummary> {
  const todayStr = getKstDateString();
  const yesterdayStr = shiftDateString(todayStr, -1);
  const recentDates = getRecentDateStrings(todayStr, 30);
  const recentMonths = getRecentMonthStrings(todayStr, 12);
  const cfg = getSupabaseConfig();

  if (!cfg) {
    return {
      configured: false,
      today: emptyDailyRow(todayStr),
      yesterday: emptyDailyRow(yesterdayStr),
      total: {
        unique_visitors: 0,
        page_views: 0,
        excel_downloads: 0,
        excel_downloads_en: 0,
        excel_downloads_ko: 0,
        first_date: null,
      },
      daily: recentDates.map(emptyDailyRow),
      monthly: recentMonths.map((month) => ({
        month,
        unique_visitors: 0,
        page_views: 0,
        excel_downloads: 0,
        excel_downloads_en: 0,
        excel_downloads_ko: 0,
      })),
      topTickersToday: [],
      topTickersTotal: [],
      recentDownloads: [],
      generatedAt: new Date().toISOString(),
    };
  }

  const [dailyRows, topTodayRaw, topTotalRaw, recentRes] = await Promise.all([
    fetchAllDailyStats(cfg),
    callSupabaseRpc<TickerStatRow[]>(
      "get_top_tickers",
      { p_stat_date: todayStr, p_limit: 10 },
      5000
    ),
    callSupabaseRpc<TickerStatRow[]>(
      "get_top_tickers",
      { p_stat_date: null, p_limit: 20 },
      5000
    ),
    fetch(
      `${cfg.url}/rest/v1/download_events?select=id,created_at,ticker,language,elapsed_ms&order=created_at.desc&limit=50`,
      {
        method: "GET",
        headers: buildSupabaseHeaders(cfg.key),
        cache: "no-store",
        signal: AbortSignal.timeout(5000),
      }
    ),
  ]);

  if (!recentRes.ok) {
    throw new Error(
      `Failed reading download_events: HTTP ${recentRes.status}`
    );
  }
  const recentDownloads = (await recentRes.json()) as DownloadEventRow[];

  const { byDate, today, total } = summarizeDailyStats(dailyRows, todayStr);
  const yesterday = byDate.get(yesterdayStr) ?? emptyDailyRow(yesterdayStr);

  const daily = recentDates.map((d) => byDate.get(d) ?? emptyDailyRow(d));

  const monthMap = new Map<string, MonthlyStatRow>();
  for (const m of recentMonths) {
    monthMap.set(m, {
      month: m,
      unique_visitors: 0,
      page_views: 0,
      excel_downloads: 0,
      excel_downloads_en: 0,
      excel_downloads_ko: 0,
    });
  }
  for (const row of byDate.values()) {
    const ym = row.stat_date.slice(0, 7);
    const bucket = monthMap.get(ym);
    if (!bucket) continue;
    bucket.unique_visitors += row.unique_visitors;
    bucket.page_views += row.page_views;
    bucket.excel_downloads += row.excel_downloads;
    bucket.excel_downloads_en += row.excel_downloads_en;
    bucket.excel_downloads_ko += row.excel_downloads_ko;
  }

  const metaMap = getStockMetaMap();
  const normalizeTickers = (items: TickerStatRow[] | null): TickerStatRow[] =>
    (items ?? []).map((item) => {
      const key = item.ticker.toUpperCase();
      const meta = metaMap.get(key);
      return {
        ticker: item.ticker,
        company: meta?.company || "",
        sector: meta?.sector || "",
        count: Number(item.count) || 0,
        en: Number(item.en) || 0,
        ko: Number(item.ko) || 0,
      };
    });

  return {
    configured: true,
    today,
    yesterday,
    total,
    daily,
    monthly: recentMonths.map((m) => monthMap.get(m)!),
    topTickersToday: normalizeTickers(topTodayRaw),
    topTickersTotal: normalizeTickers(topTotalRaw),
    recentDownloads,
    generatedAt: new Date().toISOString(),
  };
}

interface RawTickerDownloadStatRow {
  ticker: string;
  total_count: number;
  en_count: number;
  ko_count: number;
  unique_downloaders: number;
  avg_elapsed_ms: number | null;
  last_downloaded_at: string | null;
}

/**
 * Returns period-filtered per-ticker download statistics enriched with company metadata.
 */
export async function getTickerDownloadStats(
  range: AnalyticsDateRange = "7d",
  limit = 200
): Promise<TickerDownloadStatsResponse> {
  const { startDate, endDate } = resolveKstDateRange(range);
  const cfg = getSupabaseConfig();
  const safeLimit = Math.max(1, Math.min(500, Math.floor(limit) || 200));

  if (!cfg) {
    return {
      configured: false,
      range,
      startDate,
      endDate,
      totalDownloads: 0,
      totalEn: 0,
      totalKo: 0,
      uniqueTickers: 0,
      items: [],
      generatedAt: new Date().toISOString(),
    };
  }

  const rows =
    (await callSupabaseRpc<RawTickerDownloadStatRow[]>(
      "get_ticker_download_stats",
      {
        p_start_date: startDate,
        p_end_date: endDate,
        p_limit: safeLimit,
      },
      5000
    )) ?? [];

  let totalDownloads = 0;
  let totalEn = 0;
  let totalKo = 0;
  for (const r of rows) {
    totalDownloads += Number(r.total_count) || 0;
    totalEn += Number(r.en_count) || 0;
    totalKo += Number(r.ko_count) || 0;
  }

  const metaMap = getStockMetaMap();
  const items: TickerDownloadStatItem[] = rows.map((row, idx) => {
    const ticker = row.ticker.toUpperCase();
    const meta = metaMap.get(ticker);
    const count = Number(row.total_count) || 0;
    const sharePct =
      totalDownloads > 0
        ? Math.round(((count / totalDownloads) * 100) * 10) / 10
        : 0;

    return {
      rank: idx + 1,
      ticker: row.ticker,
      company: meta?.company || "",
      sector: meta?.sector || "",
      marketCap: meta?.marketCap ?? null,
      count,
      en: Number(row.en_count) || 0,
      ko: Number(row.ko_count) || 0,
      sharePct,
      uniqueDownloaders: Number(row.unique_downloaders) || 0,
      avgElapsedMs:
        row.avg_elapsed_ms !== null && row.avg_elapsed_ms !== undefined
          ? Number(row.avg_elapsed_ms)
          : null,
      lastDownloadedAt: row.last_downloaded_at || null,
    };
  });

  return {
    configured: true,
    range,
    startDate,
    endDate,
    totalDownloads,
    totalEn,
    totalKo,
    uniqueTickers: items.length,
    items,
    generatedAt: new Date().toISOString(),
  };
}

interface RawDownloadEventWithDateRow {
  id: number;
  created_at: string;
  stat_date: string;
  ticker: string;
  language: "en" | "ko";
  elapsed_ms: number | null;
}

/**
 * Returns recent download logs filtered by KST date range, language, and ticker/company query.
 */
export async function getFilteredDownloadLogs({
  range = "7d",
  q = "",
  lang = "all",
  limit = 100,
}: {
  range?: AnalyticsDateRange;
  q?: string;
  lang?: DownloadLanguageFilter;
  limit?: number;
}): Promise<FilteredDownloadLogsResponse> {
  const { startDate, endDate } = resolveKstDateRange(range);
  const trimmedQ = q.trim();
  const cfg = getSupabaseConfig();
  const safeLimit = Math.max(1, Math.min(200, Math.floor(limit) || 100));

  if (!cfg) {
    return {
      configured: false,
      range,
      startDate,
      endDate,
      lang,
      q: trimmedQ,
      items: [],
      generatedAt: new Date().toISOString(),
    };
  }

  const metaMap = getStockMetaMap();
  const params = new URLSearchParams();
  params.set("select", "id,created_at,stat_date,ticker,language,elapsed_ms");
  params.set("order", "created_at.desc");
  params.set("limit", String(safeLimit));

  if (startDate) {
    params.append("stat_date", `gte.${startDate}`);
  }
  if (endDate) {
    params.append("stat_date", `lte.${endDate}`);
  }
  if (lang === "en" || lang === "ko") {
    params.append("language", `eq.${lang}`);
  }

  if (trimmedQ) {
    const qLower = trimmedQ.toLowerCase();
    const matchedTickers: string[] = [];
    for (const [ticker, meta] of metaMap.entries()) {
      if (
        ticker.toLowerCase().includes(qLower) ||
        meta.company.toLowerCase().includes(qLower)
      ) {
        matchedTickers.push(ticker);
        if (matchedTickers.length >= 60) break;
      }
    }

    const safeQ = trimmedQ.replace(/[,()*%"\\]/g, "").trim();
    const inList = matchedTickers
      .map((t) => `"${t.replace(/"/g, "")}"`)
      .join(",");

    if (matchedTickers.length > 0 && safeQ) {
      params.append("or", `(ticker.ilike.*${safeQ}*,ticker.in.(${inList}))`);
    } else if (safeQ) {
      params.append("ticker", `ilike.*${safeQ}*`);
    } else if (matchedTickers.length > 0) {
      params.append("ticker", `in.(${inList})`);
    }
  }

  const res = await fetch(
    `${cfg.url}/rest/v1/download_events?${params.toString()}`,
    {
      method: "GET",
      headers: buildSupabaseHeaders(cfg.key),
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    }
  );

  if (!res.ok) {
    throw new Error(`Failed reading download_events: HTTP ${res.status}`);
  }

  const rows = (await res.json()) as RawDownloadEventWithDateRow[];
  const items: FilteredDownloadLogItem[] = rows.map((row) => {
    const meta = metaMap.get(row.ticker.toUpperCase());
    return {
      id: row.id,
      created_at: row.created_at,
      stat_date: row.stat_date,
      ticker: row.ticker,
      company: meta?.company || "",
      sector: meta?.sector || "",
      language: row.language,
      elapsed_ms: row.elapsed_ms,
    };
  });

  return {
    configured: true,
    range,
    startDate,
    endDate,
    lang,
    q: trimmedQ,
    items,
    generatedAt: new Date().toISOString(),
  };
}
