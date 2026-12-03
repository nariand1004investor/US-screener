"""Lightweight daily updater for US screener marketCap, price, rank, and updatedAt.

Runs standalone (without .cache/sec_facts/) in GitHub Actions or locally via:
    python scripts/update_market_cap.py
Preserves 100% of existing 10-year financial metrics and histories.
"""

from __future__ import annotations

import datetime
import gzip
import json
import os
import sys
import time
import urllib.error
import urllib.request
import zlib
from pathlib import Path
from typing import Any

try:
    import requests  # type: ignore[import-untyped]
except ImportError:
    requests = None  # type: ignore[assignment]

# Ensure clean UTF-8 output on Windows consoles.
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

DATA_PATH = Path("public/data/revenue_screener.json")
NASDAQ_SCREENER_URL = (
    "https://api.nasdaq.com/api/screener/stocks?tableonly=true&limit=10000&download=true"
)
NASDAQ_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "en-US,en;q=0.9",
    "Accept-Encoding": "gzip, deflate",
    "Origin": "https://www.nasdaq.com",
    "Referer": "https://www.nasdaq.com/",
}

MAX_RETRIES = 3
REQUEST_TIMEOUT_SEC = 30
KEY_MEGA_CAP_TICKERS = ("AAPL", "MSFT", "NVDA", "AMZN", "GOOGL")


def parse_number(raw: Any) -> float | None:
    """Parse numeric string like '$3,450,000,000' or '$229.87' to float."""
    if raw is None or isinstance(raw, bool):
        return None
    if isinstance(raw, (int, float)):
        return float(raw)
    cleaned = str(raw).replace("$", "").replace(",", "").strip()
    if not cleaned or cleaned in {"-", "--", "N/A", "NA", "null", "None"}:
        return None
    try:
        return float(cleaned)
    except ValueError:
        return None


def normalize_display_ticker(symbol: str) -> str:
    """Normalize Nasdaq symbol for display (e.g. BRK/B -> BRK.B)."""
    return symbol.strip().upper().replace("/", ".")


def ticker_lookup_candidates(ticker: str) -> list[str]:
    """Generate exact and separator-normalized keys for resilient matching."""
    t = ticker.strip().upper()
    if not t:
        return []
    candidates = [t]
    for alt in (t.replace(".", "/"), t.replace("-", "."), t.replace(".", "-")):
        if alt not in candidates:
            candidates.append(alt)
    return candidates


def fetch_nasdaq_payload() -> dict[str, Any]:
    """Fetch Nasdaq Screener JSON with browser headers and up to 3 retries."""
    retry_delays = [2.0, 5.0, 10.0]
    last_err: Exception | None = None

    for attempt in range(MAX_RETRIES + 1):
        try:
            if requests is not None:
                resp = requests.get(
                    NASDAQ_SCREENER_URL,
                    headers=NASDAQ_HEADERS,
                    timeout=REQUEST_TIMEOUT_SEC,
                )
                if resp.status_code in {403, 429, 500, 502, 503, 504}:
                    raise RuntimeError(f"HTTP {resp.status_code} from Nasdaq API")
                resp.raise_for_status()
                payload = resp.json()
            else:
                req = urllib.request.Request(
                    NASDAQ_SCREENER_URL,
                    headers=NASDAQ_HEADERS,
                    method="GET",
                )
                with urllib.request.urlopen(req, timeout=REQUEST_TIMEOUT_SEC) as resp:
                    raw_bytes = resp.read()
                    enc = (resp.headers.get("Content-Encoding") or "").lower()
                    if "gzip" in enc or raw_bytes[:2] == b"\x1f\x8b":
                        raw_bytes = gzip.decompress(raw_bytes)
                    elif "deflate" in enc:
                        raw_bytes = zlib.decompress(raw_bytes)
                    payload = json.loads(raw_bytes.decode("utf-8"))

            if not isinstance(payload, dict):
                raise ValueError("Nasdaq response JSON is not an object")
            return payload
        except Exception as exc:  # noqa: BLE001
            last_err = exc
            if attempt < MAX_RETRIES:
                delay = retry_delays[attempt]
                print(
                    f"[WARN] Nasdaq API attempt {attempt + 1}/{MAX_RETRIES + 1} failed: {exc}. "
                    f"Retrying in {delay:.0f}s...",
                    flush=True,
                )
                time.sleep(delay)
            else:
                break

    raise RuntimeError(f"Nasdaq Screener API failed after {MAX_RETRIES + 1} attempts: {last_err}")


def build_nasdaq_lookup(payload: dict[str, Any]) -> dict[str, dict[str, Any]]:
    """Parse Nasdaq screener rows into normalized ticker -> market data lookup."""
    rows = payload.get("data", {}).get("rows")
    if not isinstance(rows, list) or not rows:
        raise ValueError("Nasdaq response missing data.rows list")

    by_ticker: dict[str, dict[str, Any]] = {}
    for row in rows:
        if not isinstance(row, dict):
            continue
        raw_symbol = str(row.get("symbol", "")).strip()
        if not raw_symbol:
            continue
        market_cap = parse_number(row.get("marketCap"))
        if market_cap is None or market_cap <= 0:
            continue

        ticker = normalize_display_ticker(raw_symbol)
        price = parse_number(row.get("lastsale"))
        entry = {
            "ticker": ticker,
            "marketCap": int(round(market_cap)),
            "price": round(price, 2) if price is not None and price > 0 else None,
            "company": str(row.get("name", "")).strip(),
            "country": str(row.get("country", "")).strip(),
            "sector": str(row.get("sector", "")).strip(),
            "industry": str(row.get("industry", "")).strip(),
        }

        existing = by_ticker.get(ticker)
        if existing is None or entry["marketCap"] > existing["marketCap"]:
            by_ticker[ticker] = entry

    return by_ticker


def atomic_write_compact_json(path: Path, payload: dict[str, Any]) -> None:
    """Write compact UTF-8 JSON atomically using a temp file and os.replace."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_name(f"{path.name}.tmp")
    with tmp_path.open("w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp_path, path)


def main() -> int:
    if not DATA_PATH.exists():
        print(f"[ERROR] Existing screener JSON not found: {DATA_PATH}", file=sys.stderr)
        return 1

    try:
        existing_payload = json.loads(DATA_PATH.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        print(f"[ERROR] Failed to read {DATA_PATH}: {exc}", file=sys.stderr)
        return 1

    existing_stocks = existing_payload.get("stocks")
    if not isinstance(existing_stocks, list) or not existing_stocks:
        print(f"[ERROR] {DATA_PATH} contains no valid 'stocks' list.", file=sys.stderr)
        return 1

    existing_count = len(existing_stocks)
    prev_updated_at = str(existing_payload.get("updatedAt", ""))
    print(
        f"[1/3] Loaded {existing_count:,} stocks from {DATA_PATH} (updatedAt={prev_updated_at})",
        flush=True,
    )

    try:
        nasdaq_payload = fetch_nasdaq_payload()
        nasdaq_lookup = build_nasdaq_lookup(nasdaq_payload)
    except Exception as exc:  # noqa: BLE001
        print(f"[ERROR] Aborting update without modifying {DATA_PATH}: {exc}", file=sys.stderr)
        return 1

    min_nasdaq_stocks = max(3000, int(existing_count * 0.70))
    if len(nasdaq_lookup) < min_nasdaq_stocks:
        print(
            f"[ERROR] Nasdaq API returned too few valid stocks ({len(nasdaq_lookup):,} < "
            f"minimum {min_nasdaq_stocks:,}). Aborting to protect existing data.",
            file=sys.stderr,
        )
        return 1

    print(
        f"[2/3] Fetched {len(nasdaq_lookup):,} valid Nasdaq screener quotes (marketCap > 0).",
        flush=True,
    )

    matched_count = 0
    mega_matched = 0
    market_cap_updated = 0
    price_updated = 0
    metadata_filled = 0

    updated_stocks: list[dict[str, Any]] = []
    for orig_idx, raw_stock in enumerate(existing_stocks):
        if not isinstance(raw_stock, dict):
            continue
        stock = dict(raw_stock)
        ticker = str(stock.get("ticker", "")).strip().upper()
        prior_rank = stock.get("rank")
        if not isinstance(prior_rank, int) or prior_rank <= 0:
            prior_rank = orig_idx + 1

        fresh: dict[str, Any] | None = None
        for cand in ticker_lookup_candidates(ticker):
            fresh = nasdaq_lookup.get(cand)
            if fresh is not None:
                break

        if fresh is not None:
            matched_count += 1
            if ticker in KEY_MEGA_CAP_TICKERS:
                mega_matched += 1

            if fresh["marketCap"] != stock.get("marketCap"):
                market_cap_updated += 1
            stock["marketCap"] = fresh["marketCap"]

            if fresh["price"] is not None:
                if fresh["price"] != stock.get("price"):
                    price_updated += 1
                stock["price"] = fresh["price"]

            for meta_key in ("company", "country", "sector", "industry"):
                if not str(stock.get(meta_key) or "").strip() and fresh.get(meta_key):
                    stock[meta_key] = fresh[meta_key]
                    metadata_filled += 1

        stock["_sortCap"] = stock.get("marketCap") if isinstance(stock.get("marketCap"), (int, float)) else 0
        stock["_priorRank"] = prior_rank
        updated_stocks.append(stock)

    min_matched = int(existing_count * 0.70)
    if matched_count < min_matched or mega_matched < 3:
        print(
            f"[ERROR] Safety threshold failed: matched {matched_count:,}/{existing_count:,} "
            f"(min {min_matched:,}), mega-cap anchors {mega_matched}/5. "
            f"Existing {DATA_PATH} left untouched.",
            file=sys.stderr,
        )
        return 1

    # Re-sort descending by latest marketCap (tie-break on prior rank) and reassign rank.
    updated_stocks.sort(key=lambda s: (-s["_sortCap"], s["_priorRank"]))
    for new_rank, stock in enumerate(updated_stocks, start=1):
        stock.pop("_sortCap", None)
        stock.pop("_priorRank", None)
        stock["rank"] = new_rank

    new_updated_at = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    out_payload = {
        "updatedAt": new_updated_at,
        "totalCount": len(updated_stocks),
        "stocks": updated_stocks,
    }
    atomic_write_compact_json(DATA_PATH, out_payload)

    print(
        f"[3/3] Saved {DATA_PATH} | Total: {len(updated_stocks):,} | Matched: {matched_count:,} "
        f"| marketCap changed: {market_cap_updated:,} | price changed: {price_updated:,} "
        f"| metadata filled: {metadata_filled:,} | updatedAt: {prev_updated_at} -> {new_updated_at}",
        flush=True,
    )
    print("\n=== Updated Top 10 by Market Cap ===")
    for s in updated_stocks[:10]:
        cap_b = (s.get("marketCap") or 0) / 1e9
        px = s.get("price")
        px_str = f"${px:,.2f}" if isinstance(px, (int, float)) else "-"
        print(f"#{s['rank']:2d} {s['ticker']:6s} | MarketCap=${cap_b:,.1f}B | Price={px_str}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
