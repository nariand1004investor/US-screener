"""Lightweight daily updater for US screener marketCap, price, PER, dividendYield, rank, and updatedAt.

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
from zoneinfo import ZoneInfo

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
PRICE_HISTORY_PATH = Path("public/data/price_history.json")
PRICE_HISTORY_MAX_MONTHS = 120
NASDAQ_SCREENER_URL = (
    "https://api.nasdaq.com/api/screener/stocks?tableonly=true&limit=10000&download=true"
)
FX_RATE_URLS = (
    "https://open.er-api.com/v6/latest/USD",
    "https://api.exchangerate-api.com/v4/latest/USD",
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
FX_HEADERS = {
    "User-Agent": NASDAQ_HEADERS["User-Agent"],
    "Accept": "application/json",
    "Accept-Encoding": "gzip, deflate",
}

MAX_RETRIES = 3
REQUEST_TIMEOUT_SEC = 30
FX_TIMEOUT_SEC = 15
KEY_MEGA_CAP_TICKERS = ("AAPL", "MSFT", "NVDA", "AMZN", "GOOGL")
MAX_VALID_DIVIDEND_YIELD_PCT = 50.0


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


def _get_json(url: str, headers: dict[str, str], timeout: int) -> dict[str, Any]:
    """Perform HTTP GET returning decoded JSON dict with requests or urllib fallback."""
    if requests is not None:
        resp = requests.get(url, headers=headers, timeout=timeout)
        if resp.status_code in {403, 429, 500, 502, 503, 504}:
            raise RuntimeError(f"HTTP {resp.status_code} from {url}")
        resp.raise_for_status()
        payload = resp.json()
    else:
        req = urllib.request.Request(url, headers=headers, method="GET")
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw_bytes = resp.read()
            enc = (resp.headers.get("Content-Encoding") or "").lower()
            if "gzip" in enc or raw_bytes[:2] == b"\x1f\x8b":
                raw_bytes = gzip.decompress(raw_bytes)
            elif "deflate" in enc:
                raw_bytes = zlib.decompress(raw_bytes)
            payload = json.loads(raw_bytes.decode("utf-8"))

    if not isinstance(payload, dict):
        raise ValueError(f"Response JSON from {url} is not an object")
    return payload


def fetch_nasdaq_payload() -> dict[str, Any]:
    """Fetch Nasdaq Screener JSON with browser headers and up to 3 retries."""
    retry_delays = [2.0, 5.0, 10.0]
    last_err: Exception | None = None

    for attempt in range(MAX_RETRIES + 1):
        try:
            return _get_json(NASDAQ_SCREENER_URL, NASDAQ_HEADERS, REQUEST_TIMEOUT_SEC)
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


def fetch_usd_fx_rates() -> tuple[dict[str, float], str | None, str]:
    """Fetch USD-based FX rates with 1 fallback endpoint; safe USD-only fallback on failure."""
    for fx_url in FX_RATE_URLS:
        try:
            payload = _get_json(fx_url, FX_HEADERS, FX_TIMEOUT_SEC)
            raw_rates = payload.get("rates")
            if isinstance(raw_rates, dict) and raw_rates:
                parsed: dict[str, float] = {"USD": 1.0}
                for cur_key, rate_val in raw_rates.items():
                    if not isinstance(cur_key, str) or isinstance(rate_val, bool):
                        continue
                    if isinstance(rate_val, (int, float)) and rate_val > 0:
                        parsed[cur_key.strip().upper()] = float(rate_val)
                if len(parsed) > 10:
                    fx_ts = datetime.datetime.now(datetime.timezone.utc).strftime(
                        "%Y-%m-%dT%H:%M:%SZ"
                    )
                    return parsed, fx_ts, fx_url
        except Exception as exc:  # noqa: BLE001
            print(f"[WARN] FX rate fetch failed ({fx_url}): {exc}", flush=True)

    print(
        "[WARN] All FX rate endpoints failed; continuing with USD-only PER/dividend calculations.",
        flush=True,
    )
    return {"USD": 1.0}, None, "USD-only fallback"


def to_usd(amount: Any, currency: str | None, fx_rates: dict[str, float]) -> float | None:
    """Convert a financial metric in local reporting currency to USD using FX table."""
    if amount is None or isinstance(amount, bool) or not isinstance(amount, (int, float)):
        return None
    cur = str(currency or "USD").strip().upper() or "USD"
    if cur == "USD":
        return float(amount)
    rate = fx_rates.get(cur)
    if rate is None or rate <= 0:
        return None
    return float(amount) / rate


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
    for attempt in range(4):
        try:
            os.replace(tmp_path, path)
            return
        except PermissionError:
            if attempt >= 3:
                raise
            time.sleep(0.5 * (attempt + 1))


def round_price_point(price: float) -> float:
    """Round price to 2 decimals (>= $1) or 4 decimals (< $1)."""
    return round(price, 4) if price < 1.0 else round(price, 2)


def ym_to_index(ym: str) -> int:
    """Convert YYYY-MM string to sequential integer month index."""
    year_str, month_str = ym.split("-", 1)
    return int(year_str) * 12 + (int(month_str) - 1)


def index_to_ym(idx: int) -> str:
    """Convert sequential integer month index back to YYYY-MM string."""
    year, month_zero = divmod(idx, 12)
    return f"{year:04d}-{month_zero + 1:02d}"


def get_us_market_ym(now_utc: datetime.datetime | None = None) -> str:
    """Return current YYYY-MM in US Eastern Time (America/New_York)."""
    utc_dt = now_utc or datetime.datetime.now(datetime.timezone.utc)
    if utc_dt.tzinfo is None:
        utc_dt = utc_dt.replace(tzinfo=datetime.timezone.utc)
    try:
        ny_tz = ZoneInfo("America/New_York")
        ny_dt = utc_dt.astimezone(ny_tz)
    except Exception:  # noqa: BLE001
        ny_dt = utc_dt.astimezone(datetime.timezone(datetime.timedelta(hours=-5)))
    return f"{ny_dt.year:04d}-{ny_dt.month:02d}"


def update_price_series_incremental(
    start_ym: str,
    values: list[Any],
    current_ym: str,
    latest_price: float,
    max_months: int = PRICE_HISTORY_MAX_MONTHS,
) -> tuple[str, list[float | None], bool]:
    """Overwrite current month's close or append next month(s), preserving 120-month cap."""
    rounded = round_price_point(latest_price)
    cleaned: list[float | None] = [
        round_price_point(float(v))
        if isinstance(v, (int, float)) and not isinstance(v, bool) and v > 0
        else None
        for v in values
    ]
    if not cleaned:
        return current_ym, [rounded], True

    start_idx = ym_to_index(start_ym)
    last_idx = start_idx + len(cleaned) - 1
    cur_idx = ym_to_index(current_ym)

    if cur_idx < last_idx:
        return start_ym, cleaned, False

    if cur_idx == last_idx:
        prev = cleaned[-1]
        cleaned[-1] = rounded
        changed = prev != rounded
    else:
        gap = cur_idx - last_idx - 1
        if gap > 0:
            cleaned.extend([None] * gap)
        cleaned.append(rounded)
        changed = True

    if len(cleaned) > max_months:
        trim = len(cleaned) - max_months
        cleaned = cleaned[trim:]
        start_idx += trim
        changed = True

    while cleaned and cleaned[0] is None:
        cleaned.pop(0)
        start_idx += 1
        changed = True

    return index_to_ym(start_idx), cleaned, changed


def update_price_history_file(
    price_history_path: Path,
    stocks: list[dict[str, Any]],
    now_utc: datetime.datetime | None = None,
) -> tuple[bool, dict[str, int]]:
    """Incrementally update public/data/price_history.json if present on disk."""
    if not price_history_path.exists():
        print(
            f"[INFO] {price_history_path} not found; skipping incremental price history update.",
            flush=True,
        )
        return False, {}

    try:
        raw_doc = json.loads(price_history_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as exc:
        print(
            f"[WARN] Could not parse {price_history_path}; skipping incremental price update ({exc}).",
            file=sys.stderr,
            flush=True,
        )
        return False, {}

    existing_data = raw_doc.get("data") if isinstance(raw_doc, dict) else None
    if not isinstance(existing_data, dict):
        print(
            f"[WARN] {price_history_path} missing 'data' map; skipping incremental price update.",
            file=sys.stderr,
            flush=True,
        )
        return False, {}

    current_ym = get_us_market_ym(now_utc)
    updated_data: dict[str, list[Any]] = dict(existing_data)
    stats = {"updated": 0, "appended": 0, "added": 0}

    for stock in stocks:
        ticker = str(stock.get("ticker", "")).strip().upper()
        price = stock.get("price")
        if (
            not ticker
            or isinstance(price, bool)
            or not isinstance(price, (int, float))
            or price <= 0
        ):
            continue

        existing_entry = updated_data.get(ticker)
        if (
            isinstance(existing_entry, list)
            and len(existing_entry) == 2
            and isinstance(existing_entry[0], str)
            and isinstance(existing_entry[1], list)
            and len(existing_entry[1]) > 0
        ):
            prev_len = len(existing_entry[1])
            prev_start = existing_entry[0]
            new_start, new_vals, changed = update_price_series_incremental(
                prev_start, existing_entry[1], current_ym, float(price)
            )
            if changed:
                updated_data[ticker] = [new_start, new_vals]
                if len(new_vals) > prev_len or (
                    len(new_vals) == prev_len and new_start != prev_start
                ):
                    stats["appended"] += 1
                else:
                    stats["updated"] += 1
        else:
            updated_data[ticker] = [current_ym, [round_price_point(float(price))]]
            stats["added"] += 1

    utc_dt = now_utc or datetime.datetime.now(datetime.timezone.utc)
    if utc_dt.tzinfo is None:
        utc_dt = utc_dt.replace(tzinfo=datetime.timezone.utc)
    out_payload = {
        "updatedAt": utc_dt.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "data": updated_data,
    }
    atomic_write_compact_json(price_history_path, out_payload)
    print(
        f"[5/5] Updated {price_history_path} ({current_ym}) | Total: {len(updated_data):,} | "
        f"same-month updated: {stats['updated']:,} | new-month appended: {stats['appended']:,} | "
        f"new tickers added: {stats['added']:,}",
        flush=True,
    )
    return True, stats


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
        f"[1/4] Loaded {existing_count:,} stocks from {DATA_PATH} (updatedAt={prev_updated_at})",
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
        f"[2/4] Fetched {len(nasdaq_lookup):,} valid Nasdaq screener quotes (marketCap > 0).",
        flush=True,
    )

    fx_rates, fx_updated_at, fx_source = fetch_usd_fx_rates()
    print(
        f"[3/4] FX rates source: {fx_source} | Currencies loaded: {len(fx_rates):,}",
        flush=True,
    )

    matched_count = 0
    mega_matched = 0
    market_cap_updated = 0
    price_updated = 0
    metadata_filled = 0
    per_computed = 0
    yield_computed = 0
    yield_filtered = 0
    used_currencies: set[str] = {"USD"}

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

        cur = str(stock.get("currency") or "").strip().upper()
        if cur:
            used_currencies.add(cur)

        mcap = stock.get("marketCap")
        valid_mcap = isinstance(mcap, (int, float)) and not isinstance(mcap, bool) and mcap > 0

        # Calculate daily PER = Market Cap (USD) / Latest Annual Net Income (USD)
        ni_usd = to_usd(stock.get("latestNetIncome"), cur or "USD", fx_rates)
        if valid_mcap and ni_usd is not None and ni_usd > 0:
            per_val = round(float(mcap) / ni_usd, 1)
            if per_val >= 0.1:
                stock["per"] = per_val
                per_computed += 1
            else:
                stock["per"] = None
        else:
            stock["per"] = None

        # Calculate daily Dividend Yield (%) = (Latest Dividends Paid (USD) / Market Cap) * 100
        div_usd = to_usd(stock.get("latestDividendsPaid"), cur or "USD", fx_rates)
        if valid_mcap and div_usd is not None and div_usd > 0:
            raw_yield = (div_usd / float(mcap)) * 100.0
            if raw_yield <= MAX_VALID_DIVIDEND_YIELD_PCT:
                stock["dividendYield"] = round(raw_yield, 2)
                yield_computed += 1
            else:
                stock["dividendYield"] = None
                yield_filtered += 1
        else:
            stock["dividendYield"] = None

        stock["_sortCap"] = float(mcap) if valid_mcap else 0.0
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

    compact_fx_rates = {
        c: round(fx_rates[c], 6) for c in sorted(used_currencies) if c in fx_rates
    }
    new_updated_at = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    out_payload = {
        "updatedAt": new_updated_at,
        "fxUpdatedAt": fx_updated_at,
        "fxRates": compact_fx_rates,
        "totalCount": len(updated_stocks),
        "stocks": updated_stocks,
    }
    atomic_write_compact_json(DATA_PATH, out_payload)

    print(
        f"[4/4] Saved {DATA_PATH} | Total: {len(updated_stocks):,} | Matched: {matched_count:,} "
        f"| marketCap changed: {market_cap_updated:,} | price changed: {price_updated:,} "
        f"| PER: {per_computed:,} | DivYield: {yield_computed:,} (filtered>{MAX_VALID_DIVIDEND_YIELD_PCT:.0f}%: {yield_filtered}) "
        f"| updatedAt: {prev_updated_at} -> {new_updated_at}",
        flush=True,
    )
    print("\n=== Updated Top 10 by Market Cap ===")
    for s in updated_stocks[:10]:
        cap_b = (s.get("marketCap") or 0) / 1e9
        px = s.get("price")
        px_str = f"${px:,.2f}" if isinstance(px, (int, float)) else "-"
        per_str = f"{s['per']:.1f}x" if isinstance(s.get("per"), (int, float)) else "-"
        dy_str = (
            f"{s['dividendYield']:.2f}%"
            if isinstance(s.get("dividendYield"), (int, float))
            else "-"
        )
        print(
            f"#{s['rank']:2d} {s['ticker']:6s} | MCap=${cap_b:,.1f}B | Price={px_str:8s} "
            f"| PER={per_str:7s} | DivYield={dy_str}"
        )

    update_price_history_file(PRICE_HISTORY_PATH, updated_stocks)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
