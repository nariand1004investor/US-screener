import { after, NextRequest, NextResponse } from "next/server";
import { exportSecExcel } from "@/lib/secExcelExporter";
import {
  extractTrackingContext,
  recordExcelDownloadContext,
} from "@/lib/analytics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MISSING_GEMINI_KEY_MSG =
  "Gemini API 키가 필요합니다. 상단의 'API 키 설정'에서 키를 입력해 주세요.";
const INVALID_GEMINI_KEY_MSG =
  "입력하신 Gemini API 키가 유효하지 않거나 사용 한도를 초과했습니다. 키를 다시 확인해 주세요.";

export async function POST(request: NextRequest) {
  const startedAt = Date.now();
  const trackingCtx = extractTrackingContext(request);

  let body: { ticker?: unknown; language?: unknown; apiKey?: unknown } = {};
  try {
    const parsed = await request.json();
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      body = parsed as { ticker?: unknown; language?: unknown; apiKey?: unknown };
    } else {
      return NextResponse.json(
        { error: "잘못된 요청 형식입니다." },
        { status: 400 }
      );
    }
  } catch {
    return NextResponse.json(
      { error: "잘못된 요청 형식입니다." },
      { status: 400 }
    );
  }

  const ticker = typeof body.ticker === "string" ? body.ticker.trim() : "";
  if (!ticker) {
    return NextResponse.json(
      { error: "티커 파라미터가 필요합니다." },
      { status: 400 }
    );
  }

  let language: "en" | "ko" = "en";
  if (
    body.language !== undefined &&
    body.language !== null &&
    body.language !== ""
  ) {
    if (typeof body.language !== "string") {
      return NextResponse.json(
        { error: "지원하지 않는 언어 옵션입니다. ('en' 또는 'ko')" },
        { status: 400 }
      );
    }
    const normalizedLang = body.language.trim().toLowerCase();
    if (normalizedLang === "en" || normalizedLang === "ko") {
      language = normalizedLang;
    } else {
      return NextResponse.json(
        { error: "지원하지 않는 언어 옵션입니다. ('en' 또는 'ko')" },
        { status: 400 }
      );
    }
  }

  const userEmail = process.env.SEC_USER_EMAIL?.trim() || "";

  if (language === "en") {
    const response = await exportSecExcel({
      ticker,
      apiKey: "",
      userEmail,
      language: "en",
    });
    if (response.status === 200 && trackingCtx) {
      const elapsedMs = Date.now() - startedAt;
      try {
        after(async () => {
          await recordExcelDownloadContext(trackingCtx, ticker, "en", elapsedMs);
        });
      } catch {
        // Never allow analytics scheduling to interrupt downloads.
      }
    }
    return response;
  }

  const bodyApiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
  const headerApiKey = request.headers.get("x-gemini-api-key")?.trim() || "";
  const apiKey = bodyApiKey || headerApiKey;

  if (!apiKey) {
    return NextResponse.json({ error: MISSING_GEMINI_KEY_MSG }, { status: 401 });
  }

  try {
    const checkRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(
        apiKey
      )}`,
      { method: "GET", signal: AbortSignal.timeout(8000) }
    );
    if ([400, 401, 403, 429].includes(checkRes.status)) {
      return NextResponse.json(
        { error: INVALID_GEMINI_KEY_MSG },
        { status: 401 }
      );
    }
  } catch {
    // On transient network timeout, continue to exportSecExcel which has its own handling.
  }

  const response = await exportSecExcel({
    ticker,
    apiKey,
    userEmail,
    language: "ko",
  });
  if (response.status === 200 && trackingCtx) {
    const elapsedMs = Date.now() - startedAt;
    try {
      after(async () => {
        await recordExcelDownloadContext(trackingCtx, ticker, "ko", elapsedMs);
      });
    } catch {
      // Never allow analytics scheduling to interrupt downloads.
    }
  }
  return response;
}
