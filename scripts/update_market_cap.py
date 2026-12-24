"""Lightweight daily updater for US screener marketCap, price, PER, dividendYield, rank, and updatedAt.

Runs standalone (without .cache/sec_facts/) in GitHub Actions or locally via:
    python scripts/update_market_cap.py                      # auto: Nasdaq -> TradingView fallback
    python scripts/update_market_cap.py --source tradingview --dry-run
Preserves 100% of existing 10-year financial metrics and histories.

Quote sources only supply price + market cap (+ empty-metadata fill). PER and dividend
yield are always derived locally from marketCap and SEC latestNetIncome /
latestDividendsPaid, so their units and null handling are source-independent.
"""

from __future__ import annotations

import argparse
import datetime
import gzip
import json
import math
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

# Nasdaq (primary): fail fast so a silently-dropping firewall cannot stall the job.
NASDAQ_MAX_ATTEMPTS = 2
NASDAQ_TIMEOUT_SEC = 12
NASDAQ_RETRY_DELAY_SEC = 3.0

# TradingView America scanner (fallback).
TRADINGVIEW_SCAN_URL = "https://scanner.tradingview.com/america/scan"
TRADINGVIEW_EXCHANGES = ("NASDAQ", "NYSE", "AMEX", "CBOE")
TRADINGVIEW_COLUMNS = (
    "name",
    "description",
    "close",
    "market_cap_basic",
    "is_primary",
    "type",
    "exchange",
    "country",
    "price_earnings_ttm",
    "dividends_yield_current",
)
TRADINGVIEW_PAGE_SIZE = 10000
TRADINGVIEW_MAX_PAGES = 4
TRADINGVIEW_MAX_ATTEMPTS = 2
TRADINGVIEW_TIMEOUT_SEC = 30
TRADINGVIEW_HEADERS = {
    "User-Agent": NASDAQ_HEADERS["User-Agent"],
    "Accept": "application/json, text/plain, */*",
    "Accept-Encoding": "gzip, deflate",
    "Content-Type": "application/json",
    "Origin": "https://www.tradingview.com",
    "Referer": "https://www.tradingview.com/",
}
# TradingView reports one company-level market cap for every listed line (share
# classes, preferreds, ADRs) while Nasdaq uses a per-line share basis. When the
# implied share count deviates from the previous day by more than this band, the
# fallback keeps whichever basis preserves market-value continuity.
SHARE_BASIS_BAND = (0.8, 1.25)

SOURCE_CHOICES = ("auto", "nasdaq", "tradingview")
DEFAULT_SAMPLE_TICKERS = ("AAPL", "MSFT", "BRK.B", "KO", "GLPI")

FX_TIMEOUT_SEC = 15
KEY_MEGA_CAP_TICKERS = ("AAPL", "MSFT", "NVDA", "AMZN", "GOOGL")
MAX_VALID_DIVIDEND_YIELD_PCT = 50.0
# Median of new/old marketCap among matched stocks must stay inside this range;
# protects against unit/scale bugs in any source.
MEDIAN_CAP_CHANGE_RANGE = (0.67, 1.5)
# Normally ~4% of matched stocks need share-basis continuity; far more means the
# source data itself is off.
MAX_SHARE_BASIS_PRESERVED_RATIO = 0.25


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


def _request_json(
    url: str,
    headers: dict[str, str],
    timeout: int,
    body: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """HTTP GET (or POST when body is given) returning a decoded JSON dict.

    Uses requests when installed, otherwise urllib.
    """
    method = "POST" if body is not None else "GET"
    if requests is not None:
        resp = requests.request(method, url, headers=headers, json=body, timeout=timeout)
        if resp.status_code in {403, 429, 500, 502, 503, 504}:
            raise RuntimeError(f"HTTP {resp.status_code} from {url}")
        resp.raise_for_status()
        payload = resp.json()
    else:
        data = json.dumps(body).encode("utf-8") if body is not None else None
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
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


def _get_json(url: str, headers: dict[str, str], timeout: int) -> dict[str, Any]:
    """Perform HTTP GET returning decoded JSON dict."""
    return _request_json(url, headers, timeout)


def _with_retries(label: str, attempts: int, delay_sec: float, fn: Any) -> Any:
    """Call fn() up to `attempts` times with a fixed delay; re-raise the last error."""
    last_err: Exception | None = None
    for attempt in range(1, attempts + 1):
        try:
            return fn()
        except Exception as exc:  # noqa: BLE001
            last_err = exc
            if attempt < attempts:
                print(
                    f"[WARN] {label} attempt {attempt}/{attempts} failed: {exc}. "
                    f"Retrying in {delay_sec:.0f}s...",
                    flush=True,
                )
                time.sleep(delay_sec)
    raise RuntimeError(f"{label} failed after {attempts} attempts: {last_err}")


def fetch_nasdaq_payload() -> dict[str, Any]:
    """Fetch Nasdaq Screener JSON with browser headers (12s timeout, 2 attempts)."""
    return _with_retries(
        "Nasdaq Screener API",
        NASDAQ_MAX_ATTEMPTS,
        NASDAQ_RETRY_DELAY_SEC,
        lambda: _get_json(NASDAQ_SCREENER_URL, NASDAQ_HEADERS, NASDAQ_TIMEOUT_SEC),
    )


def fetch_tradingview_rows() -> list[dict[str, Any]]:
    """Fetch every NASDAQ/NYSE/AMEX/CBOE listing from TradingView's America scanner.

    Pages through the scan in TRADINGVIEW_PAGE_SIZE chunks (normally 1-2 POSTs).
    """
    rows: list[dict[str, Any]] = []
    total: int | None = None
    for page in range(TRADINGVIEW_MAX_PAGES):
        start = page * TRADINGVIEW_PAGE_SIZE
        body = {
            "filter": [
                {"left": "exchange", "operation": "in_range", "right": list(TRADINGVIEW_EXCHANGES)}
            ],
            "markets": ["america"],
            "symbols": {"query": {"types": []}, "tickers": []},
            "columns": list(TRADINGVIEW_COLUMNS),
            "sort": {"sortBy": "name", "sortOrder": "asc"},
            "range": [start, start + TRADINGVIEW_PAGE_SIZE],
        }
        payload = _with_retries(
            f"TradingView scanner page {page + 1}",
            TRADINGVIEW_MAX_ATTEMPTS,
            NASDAQ_RETRY_DELAY_SEC,
            lambda body=body: _request_json(
                TRADINGVIEW_SCAN_URL, TRADINGVIEW_HEADERS, TRADINGVIEW_TIMEOUT_SEC, body
            ),
        )
        data = payload.get("data")
        if not isinstance(data, list):
            raise ValueError(f"TradingView response missing data list: {str(payload)[:200]}")
        if isinstance(payload.get("totalCount"), int):
            total = payload["totalCount"]
        for item in data:
            values = item.get("d") if isinstance(item, dict) else None
            if isinstance(values, list) and len(values) == len(TRADINGVIEW_COLUMNS):
                rows.append(dict(zip(TRADINGVIEW_COLUMNS, values)))
        if len(data) < TRADINGVIEW_PAGE_SIZE or (total is not None and start + len(data) >= total):
            break
    if not rows:
        raise ValueError("TradingView scanner returned no rows")
    return rows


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


def build_tradingview_lookup(rows: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Parse TradingView scanner rows into the same ticker -> market data shape as Nasdaq.

    Extra keys:
      - capCandidates: possible per-line market caps (company-level cap, and the cap
        rescaled to this line's price when the company has several listed lines).
      - tvPer / tvDividendYield: TradingView's own TTM figures, for logging only.
    """
    parsed: list[dict[str, Any]] = []
    for row in rows:
        raw_symbol = str(row.get("name") or "").strip()
        cap = row.get("market_cap_basic")
        if not raw_symbol or isinstance(cap, bool) or not isinstance(cap, (int, float)):
            continue
        if not math.isfinite(cap) or cap <= 0:
            continue
        price = row.get("close")
        if isinstance(price, bool) or not isinstance(price, (int, float)) or not math.isfinite(price) or price <= 0:
            price = None
        parsed.append({**row, "_ticker": normalize_display_ticker(raw_symbol), "_cap": float(cap), "_price": price})

    # Lines of one company (share classes, preferreds) share an identical company-level cap.
    primary_price_by_cap: dict[float, float] = {}
    line_count_by_cap: dict[float, int] = {}
    for r in parsed:
        line_count_by_cap[r["_cap"]] = line_count_by_cap.get(r["_cap"], 0) + 1
        if r.get("is_primary") is True and r["_price"] is not None:
            primary_price_by_cap.setdefault(r["_cap"], r["_price"])

    by_ticker: dict[str, dict[str, Any]] = {}
    for r in parsed:
        cap = r["_cap"]
        price = r["_price"]
        candidates = [int(round(cap))]
        primary_price = primary_price_by_cap.get(cap)
        if line_count_by_cap[cap] > 1 and price is not None and primary_price:
            scaled = int(round(cap * price / primary_price))
            if scaled > 0 and scaled != candidates[0]:
                candidates.append(scaled)

        tv_per = r.get("price_earnings_ttm")
        tv_div = r.get("dividends_yield_current")
        entry = {
            "ticker": r["_ticker"],
            "marketCap": candidates[0],
            "capCandidates": candidates,
            "rawPrice": price,
            "price": round(price, 2) if price is not None else None,
            "company": str(r.get("description") or "").strip(),
            "country": str(r.get("country") or "").strip(),
            # TradingView uses a different sector/industry taxonomy than Nasdaq
            # (koreanLabels.ts maps Nasdaq names), so never fill those from here.
            "sector": "",
            "industry": "",
            "tvPer": round(tv_per, 1) if isinstance(tv_per, (int, float)) and not isinstance(tv_per, bool) else None,
            "tvDividendYield": round(tv_div, 2) if isinstance(tv_div, (int, float)) and not isinstance(tv_div, bool) else None,
        }
        existing = by_ticker.get(entry["ticker"])
        if existing is None or entry["marketCap"] > existing["marketCap"]:
            by_ticker[entry["ticker"]] = entry
    return by_ticker


def choose_fallback_market_cap(
    candidates: list[int],
    new_price: float | None,
    old_cap: Any,
    old_price: Any,
) -> tuple[int, bool]:
    """Pick a per-line market cap consistent with the existing (Nasdaq) share basis.

    Returns (marketCap, preserved_prior_share_basis).
    - If one candidate's implied share count is within SHARE_BASIS_BAND of the prior
      day's (marketCap / price), use it (fresh share count from the source).
    - Otherwise the source defines shares differently (ADR ratios, share classes,
      class-A-only counts...) or a split happened: choose, among the candidates and
      prior_shares * new_price, the one closest to the prior market cap.
    """
    valid = [c for c in candidates if c > 0]
    if not valid:
        raise ValueError("no positive market cap candidate")

    def _num(v: Any) -> float | None:
        if isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or v <= 0:
            return None
        return float(v)

    p_new, cap_old, p_old = _num(new_price), _num(old_cap), _num(old_price)
    if p_new is None or cap_old is None or p_old is None:
        return valid[0], False

    old_shares = cap_old / p_old
    best = min(valid, key=lambda c: abs(math.log((c / p_new) / old_shares)))
    ratio = (best / p_new) / old_shares
    if SHARE_BASIS_BAND[0] <= ratio <= SHARE_BASIS_BAND[1]:
        return best, False

    keep = max(1, int(round(old_shares * p_new)))
    pick = min([*valid, keep], key=lambda c: abs(math.log(c / cap_old)))
    return pick, pick == keep and pick not in valid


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
    write: bool = True,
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
    if write:
        atomic_write_compact_json(price_history_path, out_payload)
    print(
        f"[5/5] {'Updated' if write else '[dry-run] Would update'} {price_history_path} "
        f"({current_ym}) | Total: {len(updated_data):,} | "
        f"same-month updated: {stats['updated']:,} | new-month appended: {stats['appended']:,} | "
        f"new tickers added: {stats['added']:,}",
        flush=True,
    )
    return True, stats


def load_quote_lookup(source: str) -> dict[str, dict[str, Any]]:
    """Fetch and normalize quotes from one source into ticker -> market data."""
    if source == "nasdaq":
        return build_nasdaq_lookup(fetch_nasdaq_payload())
    if source == "tradingview":
        return build_tradingview_lookup(fetch_tradingview_rows())
    raise ValueError(f"Unknown quote source: {source}")


def apply_quotes(
    existing_stocks: list[Any],
    lookup: dict[str, dict[str, Any]],
    fx_rates: dict[str, float],
    source: str,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    """Merge fresh quotes into copies of existing stocks and recompute PER / dividend yield."""
    stats: dict[str, Any] = {
        "matched": 0,
        "mega_matched": 0,
        "market_cap_updated": 0,
        "price_updated": 0,
        "metadata_filled": 0,
        "per_computed": 0,
        "yield_computed": 0,
        "yield_filtered": 0,
        "share_basis_preserved": 0,
        "cap_change_ratios": [],
        "unmatched": [],
        "used_currencies": {"USD"},
    }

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
            fresh = lookup.get(cand)
            if fresh is not None:
                break

        if fresh is not None:
            stats["matched"] += 1
            if ticker in KEY_MEGA_CAP_TICKERS:
                stats["mega_matched"] += 1

            old_cap = stock.get("marketCap")
            new_cap = fresh["marketCap"]
            if source == "tradingview":
                new_cap, preserved = choose_fallback_market_cap(
                    fresh.get("capCandidates") or [new_cap],
                    fresh.get("rawPrice"),
                    old_cap,
                    stock.get("price"),
                )
                if preserved:
                    stats["share_basis_preserved"] += 1

            if (
                isinstance(old_cap, (int, float))
                and not isinstance(old_cap, bool)
                and old_cap > 0
            ):
                # Use the raw source cap (before share-basis continuity) so a
                # unit/scale bug in the source cannot be masked by the fallback logic.
                stats["cap_change_ratios"].append(fresh["marketCap"] / float(old_cap))
            if new_cap != old_cap:
                stats["market_cap_updated"] += 1
            stock["marketCap"] = new_cap

            if fresh["price"] is not None:
                if fresh["price"] != stock.get("price"):
                    stats["price_updated"] += 1
                stock["price"] = fresh["price"]

            for meta_key in ("company", "country", "sector", "industry"):
                if not str(stock.get(meta_key) or "").strip() and fresh.get(meta_key):
                    stock[meta_key] = fresh[meta_key]
                    stats["metadata_filled"] += 1
        else:
            stats["unmatched"].append(ticker)

        cur = str(stock.get("currency") or "").strip().upper()
        if cur:
            stats["used_currencies"].add(cur)

        mcap = stock.get("marketCap")
        valid_mcap = isinstance(mcap, (int, float)) and not isinstance(mcap, bool) and mcap > 0

        # Calculate daily PER = Market Cap (USD) / Latest Annual Net Income (USD)
        ni_usd = to_usd(stock.get("latestNetIncome"), cur or "USD", fx_rates)
        if valid_mcap and ni_usd is not None and ni_usd > 0:
            per_val = round(float(mcap) / ni_usd, 1)
            if per_val >= 0.1:
                stock["per"] = per_val
                stats["per_computed"] += 1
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
                stats["yield_computed"] += 1
            else:
                stock["dividendYield"] = None
                stats["yield_filtered"] += 1
        else:
            stock["dividendYield"] = None

        stock["_sortCap"] = float(mcap) if valid_mcap else 0.0
        stock["_priorRank"] = prior_rank
        updated_stocks.append(stock)

    return updated_stocks, stats


def safety_check_error(existing_count: int, stats: dict[str, Any]) -> str | None:
    """Return an error message if the merged result looks abnormal, else None."""
    min_matched = int(existing_count * 0.70)
    if stats["matched"] < min_matched or stats["mega_matched"] < 3:
        return (
            f"matched {stats['matched']:,}/{existing_count:,} (min {min_matched:,}), "
            f"mega-cap anchors {stats['mega_matched']}/{len(KEY_MEGA_CAP_TICKERS)}"
        )
    ratios = sorted(stats["cap_change_ratios"])
    if ratios:
        mid = len(ratios) // 2
        median = ratios[mid] if len(ratios) % 2 else (ratios[mid - 1] + ratios[mid]) / 2
        stats["median_cap_change"] = median
        lo, hi = MEDIAN_CAP_CHANGE_RANGE
        if not lo <= median <= hi:
            return f"median marketCap change ratio {median:.3f} outside [{lo}, {hi}]"
    preserved = stats["share_basis_preserved"]
    if stats["matched"] and preserved / stats["matched"] > MAX_SHARE_BASIS_PRESERVED_RATIO:
        return (
            f"share-basis continuity needed for {preserved:,}/{stats['matched']:,} stocks "
            f"(> {MAX_SHARE_BASIS_PRESERVED_RATIO:.0%}); source data looks inconsistent"
        )
    return None


def print_samples(
    sample_tickers: list[str],
    old_by_ticker: dict[str, dict[str, Any]],
    new_by_ticker: dict[str, dict[str, Any]],
    lookup: dict[str, dict[str, Any]],
) -> None:
    """Print before/after price, marketCap, PER, dividend yield for sample tickers."""

    def fmt_px(v: Any) -> str:
        return f"${v:,.2f}" if isinstance(v, (int, float)) else "-"

    def fmt_cap(v: Any) -> str:
        return f"${v / 1e9:,.1f}B" if isinstance(v, (int, float)) else "-"

    def fmt_per(v: Any) -> str:
        return f"{v:.1f}x" if isinstance(v, (int, float)) else "-"

    def fmt_dy(v: Any) -> str:
        return f"{v:.2f}%" if isinstance(v, (int, float)) else "-"

    print("\n=== Sample tickers (previous -> new) ===")
    for raw in sample_tickers:
        t = raw.strip().upper()
        old, new = old_by_ticker.get(t), new_by_ticker.get(t)
        if new is None:
            print(f"{t:6s} | not in {DATA_PATH}")
            continue
        old = old or {}
        fresh = next((lookup[c] for c in ticker_lookup_candidates(t) if c in lookup), None)
        ref = ""
        if fresh is not None and ("tvPer" in fresh or "tvDividendYield" in fresh):
            ref = f" | TV ref PER={fmt_per(fresh.get('tvPer'))} Div={fmt_dy(fresh.get('tvDividendYield'))}"
        elif fresh is None:
            ref = " | (unmatched: kept previous quote)"
        print(
            f"{t:6s} #{new.get('rank')} | Price {fmt_px(old.get('price'))} -> {fmt_px(new.get('price'))} "
            f"| MCap {fmt_cap(old.get('marketCap'))} -> {fmt_cap(new.get('marketCap'))} "
            f"| PER {fmt_per(old.get('per'))} -> {fmt_per(new.get('per'))} "
            f"| DivYield {fmt_dy(old.get('dividendYield'))} -> {fmt_dy(new.get('dividendYield'))}{ref}"
        )


def write_github_output(key: str, value: str) -> None:
    """Expose a value to later GitHub Actions steps when running in Actions."""
    out_path = os.environ.get("GITHUB_OUTPUT")
    if not out_path:
        return
    try:
        with open(out_path, "a", encoding="utf-8") as fh:
            fh.write(f"{key}={value}\n")
    except OSError as exc:
        print(f"[WARN] Could not write GITHUB_OUTPUT: {exc}", flush=True)


def parse_args(argv: list[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "--source",
        choices=SOURCE_CHOICES,
        default="auto",
        help="Quote source. auto = Nasdaq first, TradingView fallback (default).",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="Fetch and validate, but do not write any JSON file.",
    )
    parser.add_argument(
        "--sample",
        default=",".join(DEFAULT_SAMPLE_TICKERS),
        help="Comma-separated tickers to print before/after values for.",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)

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
        f"[1/4] Loaded {existing_count:,} stocks from {DATA_PATH} (updatedAt={prev_updated_at})"
        f"{' [dry-run]' if args.dry_run else ''}",
        flush=True,
    )

    sources = ["nasdaq", "tradingview"] if args.source == "auto" else [args.source]
    min_lookup = max(3000, int(existing_count * 0.70))
    fx_rates: dict[str, float] | None = None
    fx_updated_at: str | None = None

    chosen: str | None = None
    lookup: dict[str, dict[str, Any]] = {}
    updated_stocks: list[dict[str, Any]] = []
    stats: dict[str, Any] = {}
    for source in sources:
        started = time.monotonic()
        try:
            lookup = load_quote_lookup(source)
        except Exception as exc:  # noqa: BLE001
            print(
                f"[WARN] Quote source '{source}' failed after {time.monotonic() - started:.1f}s: {exc}",
                file=sys.stderr,
                flush=True,
            )
            continue

        if len(lookup) < min_lookup:
            print(
                f"[WARN] Quote source '{source}' returned too few valid stocks "
                f"({len(lookup):,} < minimum {min_lookup:,}); skipping.",
                file=sys.stderr,
                flush=True,
            )
            continue
        print(
            f"[2/4] Fetched {len(lookup):,} valid quotes from '{source}' (marketCap > 0) "
            f"in {time.monotonic() - started:.1f}s.",
            flush=True,
        )

        if fx_rates is None:
            fx_rates, fx_updated_at, fx_source = fetch_usd_fx_rates()
            print(
                f"[3/4] FX rates source: {fx_source} | Currencies loaded: {len(fx_rates):,}",
                flush=True,
            )

        updated_stocks, stats = apply_quotes(existing_stocks, lookup, fx_rates, source)
        err = safety_check_error(existing_count, stats)
        if err:
            print(
                f"[WARN] Safety threshold failed for '{source}': {err}; not using this source.",
                file=sys.stderr,
                flush=True,
            )
            continue
        chosen = source
        break

    if chosen is None or fx_rates is None:
        print(
            f"[ERROR] All quote sources failed ({', '.join(sources)}). "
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

    used_currencies: set[str] = stats["used_currencies"]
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
    if not args.dry_run:
        atomic_write_compact_json(DATA_PATH, out_payload)

    unmatched = stats["unmatched"]
    print(
        f"[4/4] {'[dry-run] Would save' if args.dry_run else 'Saved'} {DATA_PATH} "
        f"| source: {chosen} | Total: {len(updated_stocks):,} "
        f"| Matched: {stats['matched']:,} ({stats['matched'] / existing_count:.1%}) "
        f"| marketCap changed: {stats['market_cap_updated']:,} | price changed: {stats['price_updated']:,} "
        f"| PER: {stats['per_computed']:,} | DivYield: {stats['yield_computed']:,} "
        f"(filtered>{MAX_VALID_DIVIDEND_YIELD_PCT:.0f}%: {stats['yield_filtered']}) "
        f"| median cap change: {stats.get('median_cap_change', 1.0):.4f} "
        f"| updatedAt: {prev_updated_at} -> {new_updated_at}",
        flush=True,
    )
    if chosen == "tradingview":
        print(
            f"[INFO] TradingView share-basis continuity kept for {stats['share_basis_preserved']:,} "
            f"stocks; {len(unmatched):,} unmatched stocks keep their previous quote "
            f"(e.g. {', '.join(unmatched[:12])}).",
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

    sample_tickers = [t for t in args.sample.split(",") if t.strip()]
    if sample_tickers:
        old_by_ticker = {
            str(s.get("ticker", "")).upper(): s for s in existing_stocks if isinstance(s, dict)
        }
        new_by_ticker = {str(s.get("ticker", "")).upper(): s for s in updated_stocks}
        print_samples(sample_tickers, old_by_ticker, new_by_ticker, lookup)
        print()

    update_price_history_file(PRICE_HISTORY_PATH, updated_stocks, write=not args.dry_run)
    write_github_output("quote_source", chosen)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
