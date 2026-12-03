"""Collect official English company summaries via yfinance and summarize in Korean via Gemini API."""

from __future__ import annotations

import argparse
import importlib
import json
import logging
import os
import subprocess
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Any

# Ensure clean UTF-8 output on Windows consoles.
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")


def ensure_dependencies() -> tuple[Any, Any, Any, Any, Any]:
    """Import requests, yfinance, google-genai, and pydantic, installing missing packages if needed."""
    missing: list[str] = []
    for mod_name, pkg_name in [
        ("requests", "requests"),
        ("yfinance", "yfinance"),
        ("google.genai", "google-genai"),
        ("pydantic", "pydantic"),
    ]:
        try:
            importlib.import_module(mod_name)
        except ImportError:
            missing.append(pkg_name)

    if missing:
        print(f"[INIT] Installing missing packages: {', '.join(missing)}...", flush=True)
        subprocess.check_call([sys.executable, "-m", "pip", "install", *missing])

    import requests
    import yfinance as yf
    from google import genai
    from google.genai import types
    from pydantic import BaseModel

    return requests, yf, genai, types, BaseModel


SCREENER_JSON_PATH = Path("public/data/revenue_screener.json")
OUTPUT_JSON_PATH = Path("public/data/company_descriptions.json")
EN_CACHE_PATH = Path(".cache/company_summaries_en.json")
KO_CACHE_PATH = Path(".cache/company_summaries_ko.json")

MODEL_FALLBACK_CHAIN = [
    "gemini-2.5-flash-lite",
    "gemini-2.5-flash",
    "gemini-3.5-flash-lite",
    "gemini-3.5-flash",
]

MAX_EN_CHARS = 1800
YF_MIN_DELAY = 0.35
YF_CHECKPOINT_EVERY = 50


def atomic_write_json(path: Path, payload: Any, compact: bool = False) -> None:
    """Write JSON atomically using a temporary file and os.replace."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_name(f"{path.name}.tmp")
    with tmp_path.open("w", encoding="utf-8") as fh:
        if compact:
            json.dump(payload, fh, ensure_ascii=False, separators=(",", ":"))
        else:
            json.dump(payload, fh, ensure_ascii=False, indent=2)
    os.replace(tmp_path, path)


def load_json_dict(path: Path) -> dict[str, Any]:
    """Load JSON dictionary from disk if it exists and is valid."""
    if not path.exists():
        return {}
    try:
        with path.open("r", encoding="utf-8") as fh:
            data = json.load(fh)
        return data if isinstance(data, dict) else {}
    except (json.JSONDecodeError, OSError):
        return {}


def load_gemini_api_key() -> str:
    """Load GEMINI_API_KEY from environment or .env/.env.local/.env.txt files."""
    env_val = os.environ.get("GEMINI_API_KEY", "").strip()
    if env_val:
        return env_val

    for candidate in (Path(".env"), Path(".env.local"), Path(".env.txt")):
        if not candidate.exists():
            continue
        for raw_line in candidate.read_text(encoding="utf-8-sig", errors="ignore").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            if key.strip() == "GEMINI_API_KEY":
                cleaned = value.strip().strip('"').strip("'").strip()
                if cleaned:
                    return cleaned

    raise RuntimeError(
        "GEMINI_API_KEY not found in environment variables or .env / .env.local / .env.txt."
    )


def to_yahoo_ticker(ticker: str) -> str:
    """Convert Nasdaq/display ticker (e.g., BRK.B) to Yahoo Finance format (BRK-B)."""
    return ticker.strip().upper().replace(".", "-").replace("/", "-")


def is_rate_limit_error(exc: Exception) -> bool:
    """Check whether an exception represents HTTP 429 or rate limiting."""
    msg = str(exc).lower()
    return any(tok in msg for tok in ("429", "too many requests", "ratelimit", "rate limit"))


def is_not_found_error(exc: Exception) -> bool:
    """Check whether an exception represents a confirmed missing symbol (404)."""
    msg = str(exc).lower()
    return any(tok in msg for tok in ("404", "not found", "quote not found", "no fundamentals"))


def is_dns_offline_error(exc: Exception) -> bool:
    """Detect sandbox/offline DNS errors so they fail fast instead of burning retries."""
    msg = str(exc).lower()
    return any(
        tok in msg
        for tok in ("could not resolve host", "getaddrinfo failed", "nameresolutionerror")
    )


def fetch_english_summaries(
    requests_mod: Any,
    yf: Any,
    tickers: list[str],
    workers: int,
) -> dict[str, str | None]:
    """Collect longBusinessSummary via yfinance with 429 cooldowns and 50-stock checkpoints."""
    logging.getLogger("yfinance").setLevel(logging.CRITICAL)
    en_cache: dict[str, str | None] = load_json_dict(EN_CACHE_PATH)

    pending = [t for t in tickers if t not in en_cache]
    total_target = len(tickers)
    cached_start = total_target - len(pending)

    print(
        f"[1/2] Collecting English business summaries (yfinance) | "
        f"Total: {total_target:,} | Already cached: {cached_start:,} | To fetch: {len(pending):,}",
        flush=True,
    )

    if not pending:
        return en_cache

    cooldown_lock = threading.Lock()
    cache_lock = threading.Lock()
    thread_local = threading.local()
    cooldown_until = 0.0
    processed_new = 0
    found_new = 0
    null_new = 0
    errors_new = 0
    start_ts = time.monotonic()
    progress_step = 500 if total_target >= 500 else 25

    def get_thread_session() -> Any:
        sess = getattr(thread_local, "session", None)
        if sess is None:
            sess = requests_mod.Session()
            sess.headers.update(
                {
                    "User-Agent": (
                        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
                        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
                    )
                }
            )
            thread_local.session = sess
        return sess

    def wait_cooldown_and_pace() -> None:
        nonlocal cooldown_until
        with cooldown_lock:
            now = time.monotonic()
            wait_sec = max(0.0, cooldown_until - now)
        if wait_sec > 0:
            time.sleep(wait_sec)
        time.sleep(YF_MIN_DELAY)

    def set_global_cooldown(seconds: float) -> None:
        nonlocal cooldown_until
        with cooldown_lock:
            target_ts = time.monotonic() + seconds
            if target_ts > cooldown_until:
                cooldown_until = target_ts

    def fetch_one(ticker: str) -> tuple[str, bool, str | None]:
        """Return (ticker, should_cache, summary_or_none)."""
        yf_sym = to_yahoo_ticker(ticker)
        rate_cooldowns = [30.0, 60.0, 120.0]
        transient_backoffs = [2.0, 4.0, 8.0]

        for attempt in range(4):
            wait_cooldown_and_pace()
            try:
                info = yf.Ticker(yf_sym, session=get_thread_session()).info
                if not isinstance(info, dict):
                    return ticker, True, None
                raw_summary = info.get("longBusinessSummary")
                if isinstance(raw_summary, str):
                    cleaned = " ".join(raw_summary.split()).strip()
                    if cleaned:
                        return ticker, True, cleaned
                return ticker, True, None
            except Exception as exc:  # noqa: BLE001
                if is_dns_offline_error(exc):
                    raise RuntimeError(f"Network/DNS unavailable ({exc})") from exc
                if is_not_found_error(exc):
                    return ticker, True, None
                if is_rate_limit_error(exc):
                    if attempt < 3:
                        delay = rate_cooldowns[attempt]
                        print(
                            f"  [429] Rate limited on {ticker} ({yf_sym}); "
                            f"cooling down {int(delay)}s (retry {attempt + 1}/3)...",
                            flush=True,
                        )
                        set_global_cooldown(delay)
                        continue
                    return ticker, False, None
                if attempt < 3:
                    time.sleep(transient_backoffs[attempt])
                    continue
                return ticker, False, None
        return ticker, False, None

    worker_count = max(1, min(3, workers))
    with ThreadPoolExecutor(max_workers=worker_count) as executor:
        futures = {executor.submit(fetch_one, t): t for t in pending}
        for future in as_completed(futures):
            ticker, should_cache, summary = future.result()
            with cache_lock:
                processed_new += 1
                if should_cache:
                    en_cache[ticker] = summary
                    if summary:
                        found_new += 1
                    else:
                        null_new += 1
                else:
                    errors_new += 1

                if processed_new % YF_CHECKPOINT_EVERY == 0:
                    atomic_write_json(EN_CACHE_PATH, en_cache)

                overall_done = cached_start + processed_new
                if overall_done % progress_step == 0 or processed_new == len(pending):
                    elapsed = int(time.monotonic() - start_ts)
                    mm, ss = divmod(elapsed, 60)
                    pct = (overall_done / total_target * 100) if total_target else 100.0
                    print(
                        f"  -> EN Progress: {overall_done:,}/{total_target:,} ({pct:.1f}%) | "
                        f"New found: {found_new:,} | Null: {null_new:,} | "
                        f"Errors: {errors_new} | Elapsed: {mm:02d}:{ss:02d}",
                        flush=True,
                    )

    atomic_write_json(EN_CACHE_PATH, en_cache)
    return en_cache


def summarize_batches_korean(
    genai: Any,
    types: Any,
    BaseModel: Any,
    api_key: str,
    tickers: list[str],
    en_cache: dict[str, str | None],
    batch_size: int,
) -> dict[str, dict[str, str]]:
    """Batch-translate and summarize English business descriptions into Korean via Gemini."""

    class CompanySummaryItem(BaseModel):
        ticker: str
        summary: str
        coreBusiness: str

    class BatchSummaryResponse(BaseModel):
        items: list[CompanySummaryItem]

    ko_cache: dict[str, dict[str, str]] = load_json_dict(KO_CACHE_PATH)

    eligible = [
        t
        for t in tickers
        if isinstance(en_cache.get(t), str) and str(en_cache.get(t)).strip()
    ]
    pending = [t for t in eligible if t not in ko_cache]

    print(
        f"[2/2] Summarizing in Korean (Gemini API) | "
        f"Eligible: {len(eligible):,} | Already summarized: {len(eligible) - len(pending):,} | "
        f"To summarize: {len(pending):,}",
        flush=True,
    )

    if not pending:
        return ko_cache

    client = genai.Client(api_key=api_key)
    model_idx = 0
    backoffs = [2.0, 5.0, 12.0, 25.0]
    start_ts = time.monotonic()

    def run_batch(batch_tickers: list[str]) -> int:
        nonlocal model_idx
        payload_entries = []
        for t in batch_tickers:
            raw_en = str(en_cache[t]).strip()
            if len(raw_en) > MAX_EN_CHARS:
                raw_en = raw_en[:MAX_EN_CHARS] + "..."
            payload_entries.append({"ticker": t, "longBusinessSummary": raw_en})

        prompt = (
            "당신은 객관적인 금융 데이터 요약기입니다. 아래 JSON 배열에 있는 각 미국 상장기업의 "
            "공식 영문 기업 개요(longBusinessSummary)만을 근거로 한국어 기업 설명을 작성하세요.\n\n"
            "규칙:\n"
            "1. 제공된 영문 원문에 없는 사실을 추측하거나 과장·홍보성 형용사('세계 최고의', '혁신적인', '선도적인' 등)를 절대 쓰지 마세요.\n"
            "2. summary: 투자자가 5초 만에 해당 기업이 어떤 사업을 영위하는지 이해할 수 있도록 객관적이고 건조한 한국어 2~3문장('~합니다.' 체)으로 작성하세요.\n"
            "3. coreBusiness: 핵심 제품·서비스 또는 주요 수익원을 쉼표(,)로 구분한 짧은 한국어 키워드 1줄로 작성하세요 "
            "(예: '아이폰·맥·아이패드 하드웨어, 앱스토어·아이클라우드 서비스').\n"
            "4. 입력된 모든 ticker를 빠짐없이 정확히 같은 ticker 문자열로 items 배열에 반환하세요.\n\n"
            f"입력 데이터:\n{json.dumps(payload_entries, ensure_ascii=False)}"
        )

        allowed = set(batch_tickers)
        transient_retries = 0
        while model_idx < len(MODEL_FALLBACK_CHAIN):
            active_model = MODEL_FALLBACK_CHAIN[model_idx]
            try:
                response = client.models.generate_content(
                    model=active_model,
                    contents=prompt,
                    config=types.GenerateContentConfig(
                        response_mime_type="application/json",
                        response_schema=BatchSummaryResponse,
                        temperature=0.2,
                    ),
                )
                parsed = response.parsed
                if parsed is None and getattr(response, "text", None):
                    parsed = BatchSummaryResponse.model_validate_json(response.text)
                if parsed is None or not getattr(parsed, "items", None):
                    raise ValueError("Empty structured response from Gemini API.")

                added = 0
                for item in parsed.items:
                    t_norm = item.ticker.strip().upper()
                    if t_norm not in allowed:
                        continue
                    summary_txt = " ".join(item.summary.split()).strip()
                    core_txt = " ".join(item.coreBusiness.split()).strip()
                    if summary_txt and core_txt:
                        ko_cache[t_norm] = {
                            "summary": summary_txt,
                            "coreBusiness": core_txt,
                        }
                        added += 1

                atomic_write_json(KO_CACHE_PATH, ko_cache)
                return added
            except Exception as exc:  # noqa: BLE001
                msg = str(exc).lower()
                if any(
                    tok in msg
                    for tok in ("not found", "404", "no longer available", "not supported")
                ):
                    prev_model = active_model
                    model_idx += 1
                    if model_idx >= len(MODEL_FALLBACK_CHAIN):
                        raise RuntimeError(
                            f"All Gemini models unavailable (last failed: {prev_model}: {exc})"
                        ) from exc
                    print(
                        f"  [INFO] Model {prev_model} unavailable; falling back to {MODEL_FALLBACK_CHAIN[model_idx]}.",
                        flush=True,
                    )
                    continue
                if transient_retries < 4:
                    delay = backoffs[transient_retries]
                    transient_retries += 1
                    print(
                        f"  [WARN] Gemini batch error ({type(exc).__name__}); "
                        f"retrying in {int(delay)}s ({transient_retries}/4)...",
                        flush=True,
                    )
                    time.sleep(delay)
                    continue
                print(
                    f"  [ERROR] Gemini batch failed after retries ({exc}); skipping batch.",
                    flush=True,
                )
                return 0
        return 0

    batches = [pending[i : i + batch_size] for i in range(0, len(pending), batch_size)]
    total_batches = len(batches)
    next_milestone = 500
    done_in_run = 0

    for b_idx, batch in enumerate(batches, start=1):
        run_batch(batch)
        done_in_run += len(batch)
        if total_batches <= 10 or b_idx % 10 == 0 or b_idx == total_batches or done_in_run >= next_milestone:
            while done_in_run >= next_milestone:
                next_milestone += 500
            elapsed = int(time.monotonic() - start_ts)
            mm, ss = divmod(elapsed, 60)
            summarized_now = sum(1 for t in eligible if t in ko_cache)
            print(
                f"  -> KO Batch {b_idx:,}/{total_batches:,} | "
                f"Summarized: {summarized_now:,}/{len(eligible):,} | Elapsed: {mm:02d}:{ss:02d}",
                flush=True,
            )

    # Cleanup pass for any tickers omitted by batch responses.
    missed = [t for t in eligible if t not in ko_cache]
    if missed:
        print(f"  -> Running cleanup pass for {len(missed):,} omitted tickers...", flush=True)
        cleanup_batches = [missed[i : i + 10] for i in range(0, len(missed), 10)]
        for batch in cleanup_batches:
            run_batch(batch)

    atomic_write_json(KO_CACHE_PATH, ko_cache)
    return ko_cache


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Build Korean company overview summaries for US screener stocks."
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=0,
        help="Maximum number of top stocks to process (0 = all stocks, default: 0).",
    )
    parser.add_argument(
        "--workers",
        type=int,
        default=3,
        help="Concurrent yfinance workers (1-3, default: 3).",
    )
    parser.add_argument(
        "--batch-size",
        type=int,
        default=25,
        help="Number of companies per Gemini batch call (default: 25).",
    )
    parser.add_argument(
        "--output",
        type=str,
        default=str(OUTPUT_JSON_PATH),
        help="Output JSON path (default: public/data/company_descriptions.json).",
    )
    args = parser.parse_args()

    if args.limit < 0:
        raise ValueError("--limit must be 0 (all) or a positive integer.")
    if not SCREENER_JSON_PATH.exists():
        raise FileNotFoundError(f"Missing screener JSON: {SCREENER_JSON_PATH}")

    requests_mod, yf, genai, types, BaseModel = ensure_dependencies()
    api_key = load_gemini_api_key()

    screener_data = json.loads(SCREENER_JSON_PATH.read_text(encoding="utf-8"))
    all_stocks = screener_data.get("stocks", [])
    target_stocks = all_stocks if args.limit == 0 else all_stocks[: args.limit]
    target_tickers = [str(s["ticker"]).strip().upper() for s in target_stocks if s.get("ticker")]

    total_start = time.monotonic()
    en_cache = fetch_english_summaries(requests_mod, yf, target_tickers, args.workers)
    ko_cache = summarize_batches_korean(
        genai=genai,
        types=types,
        BaseModel=BaseModel,
        api_key=api_key,
        tickers=target_tickers,
        en_cache=en_cache,
        batch_size=max(1, min(30, args.batch_size)),
    )

    final_output: dict[str, dict[str, str]] = {}
    for t in target_tickers:
        entry = ko_cache.get(t)
        if isinstance(entry, dict) and entry.get("summary") and entry.get("coreBusiness"):
            final_output[t] = {
                "summary": entry["summary"],
                "coreBusiness": entry["coreBusiness"],
            }

    out_path = Path(args.output)
    atomic_write_json(out_path, final_output, compact=True)

    en_found_count = sum(
        1 for t in target_tickers if isinstance(en_cache.get(t), str) and str(en_cache[t]).strip()
    )
    en_null_count = sum(1 for t in target_tickers if t in en_cache and en_cache[t] is None)
    ko_count = len(final_output)
    total_count = len(target_tickers)
    file_bytes = out_path.stat().st_size if out_path.exists() else 0
    total_elapsed = int(time.monotonic() - total_start)
    em, es = divmod(total_elapsed, 60)

    print("\n=== Company Descriptions Build Summary ===")
    print(f"Output saved       : {out_path} ({file_bytes / 1024:.1f} KB)")
    print(f"Target stocks      : {total_count:,}")
    print(
        f"English summaries  : {en_found_count:,}/{total_count:,} "
        f"({(en_found_count / total_count * 100) if total_count else 0.0:.1f}%) | "
        f"Confirmed empty: {en_null_count:,}"
    )
    print(
        f"Korean summaries   : {ko_count:,}/{total_count:,} "
        f"({(ko_count / total_count * 100) if total_count else 0.0:.1f}%)"
    )
    print(f"Total elapsed      : {em:02d}:{es:02d}")

    print("\n=== Top 3 Korean Summary Samples ===")
    shown = 0
    for t in target_tickers:
        if t in final_output:
            item = final_output[t]
            print(f"\n[{t}]")
            print(f"  요약: {item['summary']}")
            print(f"  주요 사업: {item['coreBusiness']}")
            shown += 1
            if shown >= 3:
                break


if __name__ == "__main__":
    main()
