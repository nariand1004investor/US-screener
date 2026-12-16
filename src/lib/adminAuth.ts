import crypto from "crypto";
import type { NextRequest } from "next/server";

export const ADMIN_COOKIE_NAME = "us_screener_admin";
export const ADMIN_COOKIE_MAX_AGE = 60 * 60 * 24 * 30; // 30 days in seconds

function getAdminSecret(): string {
  return (process.env.ADMIN_SECRET || "").trim();
}

function sha256Buffer(value: string): Buffer {
  return crypto.createHash("sha256").update(value, "utf8").digest();
}

function signPayload(payloadB64: string, secret: string): string {
  return crypto
    .createHmac("sha256", secret)
    .update(payloadB64, "utf8")
    .digest("hex");
}

/**
 * Verifies an admin password against ADMIN_SECRET using constant-time digest comparison.
 */
export function verifyAdminPassword(input: string): boolean {
  const secret = getAdminSecret();
  if (!secret || !input) return false;
  const a = sha256Buffer(input);
  const b = sha256Buffer(secret);
  return crypto.timingSafeEqual(a, b);
}

/**
 * Creates an HMAC-SHA256 signed session token containing issued-at timestamp.
 */
export function createAdminToken(): string {
  const secret = getAdminSecret();
  if (!secret) {
    throw new Error("ADMIN_SECRET is not configured.");
  }
  const payload = Buffer.from(`v1:${Date.now()}`, "utf8").toString(
    "base64url"
  );
  const sig = signPayload(payload, secret);
  return `${payload}.${sig}`;
}

/**
 * Verifies signature and 30-day expiry of an admin session token.
 */
export function verifyAdminToken(token: string | undefined | null): boolean {
  const secret = getAdminSecret();
  if (!secret || !token || typeof token !== "string") return false;

  const dotIdx = token.indexOf(".");
  if (dotIdx <= 0) return false;

  const payloadB64 = token.slice(0, dotIdx);
  const providedSig = token.slice(dotIdx + 1);
  if (!payloadB64 || !providedSig) return false;

  const expectedSig = signPayload(payloadB64, secret);
  const providedBuf = Buffer.from(providedSig, "utf8");
  const expectedBuf = Buffer.from(expectedSig, "utf8");
  if (providedBuf.length !== expectedBuf.length) return false;
  if (!crypto.timingSafeEqual(providedBuf, expectedBuf)) return false;

  try {
    const decoded = Buffer.from(payloadB64, "base64url").toString("utf8");
    const [version, tsStr] = decoded.split(":");
    if (version !== "v1") return false;
    const issuedAt = Number(tsStr);
    if (!Number.isFinite(issuedAt)) return false;
    const ageMs = Date.now() - issuedAt;
    if (ageMs < -60_000 || ageMs > ADMIN_COOKIE_MAX_AGE * 1000) return false;
    return true;
  } catch {
    return false;
  }
}

function parseCookieHeader(
  headerValue: string | null,
  name: string
): string | undefined {
  if (!headerValue) return undefined;
  const pairs = headerValue.split(";");
  for (const pair of pairs) {
    const idx = pair.indexOf("=");
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim();
    if (key === name) {
      const raw = pair.slice(idx + 1).trim();
      try {
        return decodeURIComponent(raw);
      } catch {
        return raw;
      }
    }
  }
  return undefined;
}

/**
 * Checks whether an incoming Request/NextRequest holds a valid admin cookie.
 */
export function isAdminRequest(req: NextRequest | Request): boolean {
  let token: string | undefined;
  if ("cookies" in req && typeof req.cookies?.get === "function") {
    token = req.cookies.get(ADMIN_COOKIE_NAME)?.value;
  } else {
    token = parseCookieHeader(req.headers.get("cookie"), ADMIN_COOKIE_NAME);
  }
  return verifyAdminToken(token);
}

/**
 * Builds standard cookie options for the admin session cookie.
 */
export function getAdminCookieOptions(maxAge = ADMIN_COOKIE_MAX_AGE) {
  return {
    name: ADMIN_COOKIE_NAME,
    httpOnly: true,
    sameSite: "lax" as const,
    path: "/",
    secure: process.env.NODE_ENV === "production",
    maxAge,
  };
}
