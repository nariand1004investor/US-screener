import { NextRequest, NextResponse } from "next/server";
import { isAdminRequest } from "@/lib/adminAuth";
import {
  getAnalyticsBadgeSummary,
  getAnalyticsSummary,
  getFilteredDownloadLogs,
  getTickerDownloadStats,
  normalizeDateRange,
  normalizeLanguageFilter,
} from "@/lib/analytics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  if (!isAdminRequest(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const sp = request.nextUrl.searchParams;
  const mode = sp.get("mode");

  try {
    let payload: unknown;

    if (mode === "badge") {
      payload = await getAnalyticsBadgeSummary();
    } else if (mode === "tickers") {
      const range = normalizeDateRange(sp.get("range"), "7d");
      const limitParam = Number(sp.get("limit") || "200");
      payload = await getTickerDownloadStats(
        range,
        Number.isFinite(limitParam) ? limitParam : 200
      );
    } else if (mode === "logs") {
      const range = normalizeDateRange(sp.get("range"), "7d");
      const lang = normalizeLanguageFilter(sp.get("lang"), "all");
      const q = sp.get("q") || "";
      const limitParam = Number(sp.get("limit") || "100");
      payload = await getFilteredDownloadLogs({
        range,
        lang,
        q,
        limit: Number.isFinite(limitParam) ? limitParam : 100,
      });
    } else {
      payload = await getAnalyticsSummary();
    }

    return NextResponse.json(payload, {
      headers: {
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return NextResponse.json(
      { error: "통계 데이터를 불러오는 중 오류가 발생했습니다." },
      { status: 500 }
    );
  }
}
