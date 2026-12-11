"""Build 10-year (up to 120 months) split-adjusted monthly closing price history JSON.

Reads ticker list from public/data/revenue_screener.json and downloads monthly
split-adjusted Close prices from Yahoo Finance chart API (/v8/finance/chart)
using requests (compatible with update_market_cap.py and safe on non-ASCII Windows paths).

Example usage:
    python scripts/build_price_history.py --sample 20
    python scripts/build_price_history.py --resume
"""

from __future__ import annotations

import argparse
import datetime
import json
import math
import os
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any
from urllib.parse import quote
from zoneinfo import ZoneInfo

import requests  # type: ignore[import-untyped]
from requests.adapters import HTTPAdapter  # type: ignore[import-untyped]

# Ensure clean UTF-8 output on Windows consoles.
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

DEFAULT_INPUT_PATH = Path("public/data/revenue_screener.json")
DEFAULT_OUTPUT_PATH = Path("public/data/price_history.json")
ANCHOR_SAMPLE_TICKERS = ("AAPL", "MSFT", "NVDA", "AMZN", "COST", "MOG.B", "BRK.B")
MAX_MONTHS = 120
RETRY_BACKOFF_SECONDS = (2.0, 5.0, 12.0)
YAHOO_CHART_HOSTS = (
    "https://query1.finance.yahoo.com",
    "https://query2.finance.yahoo.com",
)
REQUEST_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "en-US,en;q=0.9",
}

try:
    NY_TZ: datetime.tzinfo = ZoneInfo("America/New_York")
except Exception:  # noqa: BLE001
    NY_TZ = datetime.timezone(datetime.timedelta(hours=-5))

_thread_local = threading.local()


def get_session() -> requests.Session:
    """Return a per-thread HTTP keep-alive session."""
    sess = getattr(_thread_local, "session", None)
    if sess is None:
        sess = requests.Session()
        sess.headers.update(REQUEST_HEADERS)
        adapter = HTTPAdapter(pool_connections=16, pool_maxsize=16)
        sess.mount("https://", adapter)
        _thread_local.session = sess
    return sess


def to_yahoo_ticker(ticker: str) -> str:
    """Convert display ticker (e.g. MOG.B, BRK/B) to Yahoo Finance symbol (MOG-B, BRK-B)."""
    return ticker.strip().upper().replace(".", "-").replace("/", "-")


def round_price(value: float) -> float:
    """Round price to 2 decimals (>= $1) or 4 decimals (< $1)."""
    return round(value, 4) if value < 1.0 else round(value, 2)


def ym_to_index(ym: str) -> int:
    """Convert YYYY-MM string to sequential integer month index."""
    year_str, month_str = ym.split("-", 1)
    return int(year_str) * 12 + (int(month_str) - 1)


def index_to_ym(idx: int) -> str:
    """Convert sequential integer month index back to YYYY-MM string."""
    year, month_zero = divmod(idx, 12)
    return f"{year:04d}-{month_zero + 1:02d}"


def atomic_write_compact_json(path: Path, payload: dict[str, Any]) -> None:
    """Write compact JSON atomically with Windows/OneDrive transient lock retry."""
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


def normalize_chart_points(
    timestamps: list[Any], closes: list[Any]
) -> tuple[str, list[float | None]] | None:
    """Convert raw Yahoo chart timestamps + split-adjusted closes into [start_ym, values]."""
    if not timestamps or not closes:
        return None

    by_ym: dict[str, float] = {}
    for ts, raw_val in zip(timestamps, closes):
        if ts is None or raw_val is None or isinstance(raw_val, bool):
            continue
        try:
            val = float(raw_val)
            dt = datetime.datetime.fromtimestamp(int(ts), tz=datetime.timezone.utc).astimezone(
                NY_TZ
            )
        except (TypeError, ValueError, OSError):
            continue
        if not math.isfinite(val) or val <= 0:
            continue
        ym = f"{dt.year:04d}-{dt.month:02d}"
        # Keep the latest valid price inside the same YYYY-MM bucket.
        by_ym[ym] = val

    if not by_ym:
        return None

    sorted_months = sorted(by_ym.keys())
    start_idx = ym_to_index(sorted_months[0])
    end_idx = ym_to_index(sorted_months[-1])

    values: list[float | None] = []
    for idx in range(start_idx, end_idx + 1):
        ym = index_to_ym(idx)
        raw = by_ym.get(ym)
        values.append(round_price(raw) if raw is not None else None)

    if len(values) > MAX_MONTHS:
        trim = len(values) - MAX_MONTHS
        values = values[trim:]
        start_idx += trim

    while values and values[0] is None:
        values.pop(0)
        start_idx += 1

    if not values:
        return None

    return index_to_ym(start_idx), values


def fetch_single_yahoo_chart(
    orig_ticker: str, max_retries: int
) -> tuple[str, tuple[str, list[float | None]] | None, str | None]:
    """Fetch 10Y monthly split-adjusted close prices for one ticker with backoff retry."""
    yahoo_sym = to_yahoo_ticker(orig_ticker)
    encoded_sym = quote(yahoo_sym, safe="-")
    session = get_session()
    last_err: str | None = None

    for attempt in range(max_retries + 1):
        host = YAHOO_CHART_HOSTS[attempt % len(YAHOO_CHART_HOSTS)]
        url = f"{host}/v8/finance/chart/{encoded_sym}?range=10y&interval=1mo"
        try:
            resp = session.get(url, timeout=15)
            if resp.status_code == 404:
                return orig_ticker, None, "404"
            if resp.status_code in {429, 500, 502, 503, 504}:
                last_err = f"HTTP {resp.status_code}"
                if attempt < max_retries:
                    delay = RETRY_BACKOFF_SECONDS[min(attempt, len(RETRY_BACKOFF_SECONDS) - 1)]
                    time.sleep(delay)
                    continue
                return orig_ticker, None, last_err

            resp.raise_for_status()
            payload = resp.json()
            chart = payload.get("chart") or {}
            if chart.get("error"):
                return orig_ticker, None, str(chart["error"])
            results = chart.get("result") or []
            if not results:
                return orig_ticker, None, "empty-result"

            res0 = results[0] or {}
            timestamps = res0.get("timestamp") or []
            quotes = (res0.get("indicators") or {}).get("quote") or []
            closes = (quotes[0] or {}).get("close") if quotes else []
            normalized = normalize_chart_points(timestamps, closes or [])
            return orig_ticker, normalized, None if normalized is not None else "no-valid-points"
        except Exception as exc:  # noqa: BLE001
            last_err = str(exc)
            if attempt < max_retries:
                delay = RETRY_BACKOFF_SECONDS[min(attempt, len(RETRY_BACKOFF_SECONDS) - 1)]
                time.sleep(delay)
            else:
                break

    return orig_ticker, None, last_err


def build_target_tickers(stocks: list[dict[str, Any]], sample_n: int) -> list[str]:
    """Build ordered ticker list; when sample_n > 0, guarantee anchor tickers are included."""
    all_tickers: list[str] = []
    seen: set[str] = set()
    for item in stocks:
        ticker = str(item.get("ticker", "")).strip().upper()
        if ticker and ticker not in seen:
            seen.add(ticker)
            all_tickers.append(ticker)

    if sample_n <= 0 or sample_n >= len(all_tickers):
        return all_tickers

    selected: list[str] = []
    selected_set: set[str] = set()
    for anchor in ANCHOR_SAMPLE_TICKERS:
        if anchor in seen and anchor not in selected_set and len(selected) < sample_n:
            selected.append(anchor)
            selected_set.add(anchor)

    for ticker in all_tickers:
        if len(selected) >= sample_n:
            break
        if ticker not in selected_set:
            selected.append(ticker)
            selected_set.add(ticker)

    return selected


def make_payload(data_map: dict[str, list[Any]]) -> dict[str, Any]:
    """Wrap ticker -> [startYm, values] map into the output payload."""
    return {
        "updatedAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "data": data_map,
    }


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Download 10-year monthly split-adjusted Close prices from Yahoo Finance."
    )
    parser.add_argument(
        "--input",
        type=str,
        default=str(DEFAULT_INPUT_PATH),
        help="Input screener JSON path (default: public/data/revenue_screener.json).",
    )
    parser.add_argument(
        "--output",
        type=str,
        default=str(DEFAULT_OUTPUT_PATH),
        help="Output price history JSON path (default: public/data/price_history.json).",
    )
    parser.add_argument(
        "--sample",
        type=int,
        default=0,
        help="Limit run to N stocks (always including AAPL, MSFT, NVDA, AMZN, COST, MOG.B, BRK.B).",
    )
    parser.add_argument(
        "--batch-size",
        type=int,
        default=100,
        help="Tickers per checkpoint batch (default: 100).",
    )
    parser.add_argument(
        "--workers",
        type=int,
        default=8,
        help="Concurrent worker threads (default: 8).",
    )
    parser.add_argument(
        "--delay",
        type=float,
        default=0.5,
        help="Delay in seconds between batches (default: 0.5).",
    )
    parser.add_argument(
        "--max-retries",
        type=int,
        default=3,
        help="Retries per ticker on rate-limit/network errors (default: 3).",
    )
    parser.add_argument(
        "--resume",
        action="store_true",
        help="Load existing output JSON and skip already collected tickers.",
    )
    args = parser.parse_args()

    if args.sample < 0:
        raise ValueError("--sample must be >= 0")
    if args.batch_size < 1:
        raise ValueError("--batch-size must be >= 1")
    if args.workers < 1:
        raise ValueError("--workers must be >= 1")

    input_path = Path(args.input)
    output_path = Path(args.output)
    if not input_path.exists():
        print(f"[ERROR] Input screener JSON not found: {input_path}", file=sys.stderr)
        return 1

    screener_doc = json.loads(input_path.read_text(encoding="utf-8"))
    stocks = screener_doc.get("stocks", [])
    if not isinstance(stocks, list) or not stocks:
        print(f"[ERROR] No stocks found in {input_path}", file=sys.stderr)
        return 1

    target_tickers = build_target_tickers(stocks, args.sample)
    data_map: dict[str, list[Any]] = {}

    if args.resume and output_path.exists():
        try:
            existing_doc = json.loads(output_path.read_text(encoding="utf-8"))
            existing_data = existing_doc.get("data", {})
            if isinstance(existing_data, dict):
                for k, v in existing_data.items():
                    if (
                        isinstance(k, str)
                        and isinstance(v, list)
                        and len(v) == 2
                        and isinstance(v[0], str)
                        and isinstance(v[1], list)
                        and len(v[1]) > 0
                    ):
                        data_map[k] = v
                print(
                    f"[INFO] --resume loaded {len(data_map):,} existing tickers from {output_path}.",
                    flush=True,
                )
        except (OSError, json.JSONDecodeError) as exc:
            print(f"[WARN] Could not load existing {output_path} for --resume ({exc}).", flush=True)

    pending_tickers = [t for t in target_tickers if t not in data_map]
    total_target = len(target_tickers)
    print(
        f"[1/2] Targets: {total_target:,} | Cached/skipped: {total_target - len(pending_tickers):,} | "
        f"To download: {len(pending_tickers):,} (batch_size={args.batch_size}, workers={args.workers})",
        flush=True,
    )

    start_time = time.monotonic()
    total_batches = math.ceil(len(pending_tickers) / args.batch_size) if pending_tickers else 0
    collected_this_run = 0
    missed_this_run = 0

    with ThreadPoolExecutor(max_workers=args.workers) as executor:
        for batch_idx in range(total_batches):
            chunk = pending_tickers[batch_idx * args.batch_size : (batch_idx + 1) * args.batch_size]
            futures = {
                executor.submit(fetch_single_yahoo_chart, t, args.max_retries): t for t in chunk
            }
            for fut in as_completed(futures):
                orig_ticker, normalized, err = fut.result()
                if normalized is not None:
                    start_ym, values = normalized
                    data_map[orig_ticker] = [start_ym, values]
                    collected_this_run += 1
                else:
                    missed_this_run += 1

            done_count = min((batch_idx + 1) * args.batch_size, len(pending_tickers))
            elapsed = int(time.monotonic() - start_time)
            mm, ss = divmod(elapsed, 60)
            if (batch_idx + 1) % 3 == 0 or (batch_idx + 1) == total_batches:
                print(
                    f"  -> Batch {batch_idx + 1}/{total_batches} ({done_count:,}/{len(pending_tickers):,}) | "
                    f"Collected: {collected_this_run:,} | Missing: {missed_this_run:,} | Elapsed: {mm:02d}:{ss:02d}",
                    flush=True,
                )

            if total_batches > 5 and (batch_idx + 1) % 5 == 0 and (batch_idx + 1) < total_batches:
                atomic_write_compact_json(output_path, make_payload(data_map))

            if (batch_idx + 1) < total_batches and args.delay > 0:
                time.sleep(args.delay)

    atomic_write_compact_json(output_path, make_payload(data_map))
    size_kb = output_path.stat().st_size / 1024.0
    print(
        f"[2/2] Saved {output_path} | Total entries: {len(data_map):,} | "
        f"Collected: {collected_this_run:,} | Missing: {missed_this_run:,} | File size: {size_kb:,.1f} KB",
        flush=True,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
