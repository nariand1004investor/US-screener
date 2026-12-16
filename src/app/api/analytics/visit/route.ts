import { NextRequest, NextResponse } from "next/server";
import { recordSiteVisit } from "@/lib/analytics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  try {
    await recordSiteVisit(request);
  } catch {
    // Ignore errors so tracking never breaks the client.
  }
  return NextResponse.json({ ok: true });
}
