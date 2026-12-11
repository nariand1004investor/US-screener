"""Build US market-cap screener JSON with 10-year annual Revenue, Net Income, Assets, and Liabilities."""

from __future__ import annotations

import argparse
import datetime
import gzip
import http.client
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

# Ensure clean UTF-8 output on Windows consoles.
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

NASDAQ_SCREENER_URL = (
    "https://api.nasdaq.com/api/screener/stocks?tableonly=true&limit=10000&download=true"
)
SEC_TICKERS_URL = "https://www.sec.gov/files/company_tickers.json"
SEC_COMPANY_FACTS_URL = "https://data.sec.gov/api/xbrl/companyfacts/CIK{cik}.json"

NASDAQ_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept": "application/json, text/plain, */*",
    "Accept-Encoding": "gzip",
    "Origin": "https://www.nasdaq.com",
    "Referer": "https://www.nasdaq.com/",
}

def _load_sec_user_email() -> str:
    env_val = os.environ.get("SEC_USER_EMAIL", "").strip()
    if env_val:
        return env_val
    for candidate in (Path(".env.local"), Path(".env")):
        if not candidate.exists():
            continue
        for raw_line in candidate.read_text(encoding="utf-8-sig", errors="ignore").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            if key.strip() == "SEC_USER_EMAIL":
                cleaned = value.strip().strip('"').strip("'").strip()
                if cleaned:
                    return cleaned
    return ""


_SEC_EMAIL = _load_sec_user_email()
SEC_HEADERS = {
    "User-Agent": (
        f"US-Screener ({_SEC_EMAIL})"
        if _SEC_EMAIL and "@" in _SEC_EMAIL
        else "US-Screener/1.0"
    ),
    "Accept": "application/json",
    "Accept-Encoding": "gzip",
}

ALLOWED_FORMS = {"10-K", "20-F", "40-F"}
MIN_PERIOD_DAYS = 330
MAX_PERIOD_DAYS = 385
SEC_REQUEST_DELAY_SECONDS = 0.15
CACHE_DIR = Path(".cache/sec_facts")
COMPANY_TICKERS_CACHE = Path(".cache/company_tickers.json")

REVENUE_TAG_PRIORITY: list[tuple[str, str]] = [
    ("us-gaap", "RevenueFromContractWithCustomerExcludingAssessedTax"),
    ("us-gaap", "Revenues"),
    ("us-gaap", "SalesRevenueNet"),
    ("us-gaap", "RevenueFromContractWithCustomerIncludingAssessedTax"),
    ("us-gaap", "SalesRevenueGoodsNet"),
    ("us-gaap", "RevenuesNetOfInterestExpense"),
    ("us-gaap", "InterestAndDividendIncomeOperating"),
    ("us-gaap", "RealEstateRevenueNet"),
    ("us-gaap", "RegulatedAndUnregulatedOperatingRevenue"),
    ("ifrs-full", "Revenue"),
    ("ifrs-full", "RevenueFromContractsWithCustomers"),
    ("ifrs-full", "RevenueFromSaleOfGoods"),
    ("ifrs-full", "RevenueAndOperatingIncome"),
]

ASC606_TAG = ("us-gaap", "RevenueFromContractWithCustomerExcludingAssessedTax")
BROADER_TOPLINE_TAGS: list[tuple[str, str]] = [
    ("us-gaap", "Revenues"),
    ("us-gaap", "RevenuesNetOfInterestExpense"),
]

NET_INCOME_TAG_PRIORITY: list[tuple[str, str]] = [
    ("us-gaap", "NetIncomeLoss"),
    ("us-gaap", "ProfitLoss"),
    ("us-gaap", "NetIncomeLossAvailableToCommonStockholdersBasic"),
    ("us-gaap", "NetIncomeLossAvailableToCommonStockholdersDiluted"),
    ("ifrs-full", "ProfitLossAttributableToOwnersOfParent"),
    ("ifrs-full", "ProfitLoss"),
]

ASSETS_TAG_PRIORITY: list[tuple[str, str]] = [
    ("us-gaap", "Assets"),
    ("ifrs-full", "Assets"),
]

LIABILITIES_DIRECT_TAGS: list[tuple[str, str]] = [
    ("us-gaap", "Liabilities"),
    ("ifrs-full", "Liabilities"),
]

LIABILITIES_PAIR_TAGS: list[tuple[tuple[str, str], tuple[str, str]]] = [
    (("us-gaap", "LiabilitiesCurrent"), ("us-gaap", "LiabilitiesNoncurrent")),
    (("ifrs-full", "CurrentLiabilities"), ("ifrs-full", "NoncurrentLiabilities")),
]

EQUITY_WITH_NCI_TAG = (
    "us-gaap",
    "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest",
)
EQUITY_PARENT_TAG = ("us-gaap", "StockholdersEquity")
MINORITY_INTEREST_TAG = ("us-gaap", "MinorityInterest")
PARTNERS_CAPITAL_TAG = ("us-gaap", "PartnersCapital")
IFRS_EQUITY_TAG = ("ifrs-full", "Equity")

DIVIDENDS_TAG_PRIORITY: list[tuple[str, str]] = [
    ("us-gaap", "PaymentsOfDividendsCommonStock"),
    ("us-gaap", "PaymentsOfDividends"),
    ("us-gaap", "PaymentsOfOrdinaryDividends"),
    ("ifrs-full", "DividendsPaidClassifiedAsFinancingActivities"),
    ("ifrs-full", "DividendsPaid"),
    ("ifrs-full", "DividendsPaidToEquityHoldersOfParentClassifiedAsFinancingActivities"),
]

BALANCE_SHEET_SCAN_TAGS: list[tuple[str, str]] = [
    *ASSETS_TAG_PRIORITY,
    *LIABILITIES_DIRECT_TAGS,
    ("us-gaap", "LiabilitiesCurrent"),
    ("us-gaap", "LiabilitiesNoncurrent"),
    ("ifrs-full", "CurrentLiabilities"),
    ("ifrs-full", "NoncurrentLiabilities"),
    EQUITY_WITH_NCI_TAG,
    EQUITY_PARENT_TAG,
    MINORITY_INTEREST_TAG,
    PARTNERS_CAPITAL_TAG,
    IFRS_EQUITY_TAG,
]

CURRENCY_CODE_RE = re.compile(r"^[A-Z]{3}$")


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


def parse_date(raw: Any) -> datetime.date | None:
    """Parse ISO YYYY-MM-DD string to date."""
    if not isinstance(raw, str) or len(raw) < 10:
        return None
    try:
        return datetime.date.fromisoformat(raw[:10])
    except ValueError:
        return None


def normalize_display_ticker(symbol: str) -> str:
    """Normalize Nasdaq symbol for display (e.g. BRK/B -> BRK.B)."""
    return symbol.strip().upper().replace("/", ".")


def atomic_write_json(path: Path, payload: Any, compact: bool = False) -> None:
    """Write JSON atomically using a temporary file and os.replace."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_name(f"{path.name}.tmp")
    with tmp_path.open("w", encoding="utf-8") as fh:
        if compact:
            json.dump(payload, fh, ensure_ascii=False, separators=(",", ":"))
        else:
            json.dump(payload, fh, ensure_ascii=False)
    os.replace(tmp_path, path)


def http_get_json(
    url: str,
    headers: dict[str, str],
    retries: int = 3,
    timeout: int = 30,
) -> dict[str, Any] | None:
    """Fetch JSON over HTTP with transparent gzip decoding and retry on transient errors."""
    backoff_seconds = [1.5, 3.0, 6.0]
    for attempt in range(retries + 1):
        req = urllib.request.Request(url, headers=headers, method="GET")
        try:
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                raw_bytes = resp.read()
                content_encoding = resp.headers.get("Content-Encoding", "").lower()
                if "gzip" in content_encoding or raw_bytes[:2] == b"\x1f\x8b":
                    raw_bytes = gzip.decompress(raw_bytes)
                return json.loads(raw_bytes.decode("utf-8"))
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                return None
            if exc.code in {429, 500, 502, 503, 504} and attempt < retries:
                delay = backoff_seconds[attempt]
                if exc.code == 429:
                    retry_after = exc.headers.get("Retry-After") if exc.headers else None
                    if retry_after:
                        try:
                            delay = max(1.0, min(15.0, float(retry_after)))
                        except ValueError:
                            pass
                time.sleep(delay)
                continue
            raise
        except (
            urllib.error.URLError,
            TimeoutError,
            OSError,
            http.client.HTTPException,
            gzip.BadGzipFile,
            json.JSONDecodeError,
        ):
            if attempt < retries:
                time.sleep(backoff_seconds[attempt])
                continue
            raise
    return None


def fetch_nasdaq_stocks(fallback_output_path: Path) -> tuple[list[dict[str, Any]], str]:
    """Fetch Nasdaq stock metadata, falling back to existing output JSON if API fails."""
    try:
        payload = http_get_json(NASDAQ_SCREENER_URL, NASDAQ_HEADERS, retries=1, timeout=30)
        rows = (payload or {}).get("data", {}).get("rows", [])
        if isinstance(rows, list) and rows:
            by_ticker: dict[str, dict[str, Any]] = {}
            for row in rows:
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
                    "rawSymbol": raw_symbol.upper(),
                    "company": str(row.get("name", "")).strip(),
                    "marketCap": int(round(market_cap)),
                    "price": round(price, 2) if price is not None else None,
                    "country": str(row.get("country", "")).strip(),
                    "sector": str(row.get("sector", "")).strip(),
                    "industry": str(row.get("industry", "")).strip(),
                }
                existing = by_ticker.get(ticker)
                if existing is None or entry["marketCap"] > existing["marketCap"]:
                    by_ticker[ticker] = entry

            stocks = sorted(by_ticker.values(), key=lambda s: s["marketCap"], reverse=True)
            if stocks:
                return stocks, "Nasdaq API"
    except Exception as exc:  # noqa: BLE001
        print(f"  [WARN] Nasdaq Screener API failed ({exc}); checking local JSON fallback...", flush=True)

    if not fallback_output_path.exists():
        raise RuntimeError("Nasdaq Screener API failed and no fallback JSON file exists.")

    with fallback_output_path.open("r", encoding="utf-8") as fh:
        existing_data = json.load(fh)
    raw_stocks = existing_data.get("stocks", [])
    if not isinstance(raw_stocks, list) or not raw_stocks:
        raise RuntimeError("Fallback JSON contains no stocks.")

    fallback_stocks: list[dict[str, Any]] = []
    for item in raw_stocks:
        ticker = str(item.get("ticker", "")).strip().upper()
        market_cap = item.get("marketCap")
        if not ticker or not isinstance(market_cap, (int, float)) or market_cap <= 0:
            continue
        fallback_stocks.append(
            {
                "ticker": ticker,
                "rawSymbol": ticker.replace(".", "/"),
                "company": str(item.get("company", "")).strip(),
                "marketCap": int(round(market_cap)),
                "price": item.get("price"),
                "country": str(item.get("country", "")).strip(),
                "sector": str(item.get("sector", "")).strip(),
                "industry": str(item.get("industry", "")).strip(),
            }
        )
    fallback_stocks.sort(key=lambda s: s["marketCap"], reverse=True)
    return fallback_stocks, f"Local fallback ({fallback_output_path})"


def build_sec_cik_lookup(
    refresh_cache: bool,
) -> tuple[dict[str, str], dict[str, tuple[str, str]], str]:
    """Load SEC ticker-to-CIK mapping from cache or fetch from sec.gov."""
    payload: dict[str, Any] | None = None
    source = "SEC cache"

    if COMPANY_TICKERS_CACHE.exists() and not refresh_cache:
        try:
            with COMPANY_TICKERS_CACHE.open("r", encoding="utf-8") as fh:
                payload = json.load(fh)
        except (json.JSONDecodeError, OSError):
            payload = None

    if payload is None:
        try:
            payload = http_get_json(SEC_TICKERS_URL, SEC_HEADERS, retries=2, timeout=30)
            if isinstance(payload, dict) and payload:
                atomic_write_json(COMPANY_TICKERS_CACHE, payload)
                source = "SEC HTTP (cached)"
        except Exception as exc:  # noqa: BLE001
            if COMPANY_TICKERS_CACHE.exists():
                print(
                    f"  [WARN] SEC tickers fetch failed ({exc}); using cached file.",
                    flush=True,
                )
                with COMPANY_TICKERS_CACHE.open("r", encoding="utf-8") as fh:
                    payload = json.load(fh)
                source = "SEC cache (fallback)"
            else:
                raise

    if not isinstance(payload, dict) or not payload:
        raise RuntimeError("SEC company_tickers.json is empty or invalid.")

    exact_map: dict[str, str] = {}
    base_map: dict[str, tuple[str, str]] = {}

    for item in payload.values():
        if not isinstance(item, dict):
            continue
        ticker_raw = str(item.get("ticker", "")).strip().upper()
        cik_raw = item.get("cik_str")
        title = str(item.get("title", "")).strip()
        if not ticker_raw or cik_raw is None:
            continue
        cik = f"{int(cik_raw):010d}"

        variants = {
            ticker_raw,
            ticker_raw.replace("-", "."),
            ticker_raw.replace("-", "/"),
            ticker_raw.replace(".", "-"),
            re.sub(r"[^A-Z0-9]", "", ticker_raw),
        }
        for variant in variants:
            if variant and variant not in exact_map:
                exact_map[variant] = cik

        base = re.split(r"[.\-/]", ticker_raw)[0]
        if base and base not in base_map:
            base_map[base] = (cik, title)

    return exact_map, base_map, source


def first_word_alnum(text: str) -> str:
    """Return normalized first alphanumeric word for conservative company matching."""
    match = re.search(r"[A-Za-z0-9]+", text.upper())
    return match.group(0) if match else ""


def resolve_cik(
    ticker: str,
    raw_symbol: str,
    company: str,
    exact_map: dict[str, str],
    base_map: dict[str, tuple[str, str]],
) -> str | None:
    """Resolve 10-digit zero-padded CIK from ticker variants with safe class-share fallback."""
    candidates = [
        ticker,
        raw_symbol,
        ticker.replace(".", "-"),
        ticker.replace(".", "/"),
        re.sub(r"[^A-Z0-9]", "", ticker),
    ]
    for cand in candidates:
        if cand in exact_map:
            return exact_map[cand]

    # Secondary fallback for share classes like BRK.A -> BRK when first word of company matches.
    if "." in ticker or "-" in ticker or "/" in raw_symbol:
        base = re.split(r"[.\-/]", ticker)[0]
        if base in base_map:
            cik, sec_title = base_map[base]
            nasdaq_first = first_word_alnum(company)
            sec_first = first_word_alnum(sec_title)
            if nasdaq_first and sec_first and nasdaq_first == sec_first:
                return cik
    return None


def fetch_sec_company_facts(
    cik: str,
    refresh_cache: bool,
    allow_sec_fetch: bool,
    stats: dict[str, int],
) -> dict[str, Any] | None:
    """Load SEC companyfacts JSON from local cache, optionally fetching when allowed."""
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    cache_path = CACHE_DIR / f"{cik}.json"

    if cache_path.exists() and not refresh_cache:
        try:
            with cache_path.open("r", encoding="utf-8") as fh:
                cached = json.load(fh)
            stats["cache_hits"] += 1
            if cached.get("_not_found"):
                return None
            return cached
        except (json.JSONDecodeError, OSError):
            pass

    if not allow_sec_fetch:
        stats["cache_misses_skipped"] += 1
        return None

    time.sleep(SEC_REQUEST_DELAY_SECONDS)
    stats["sec_requests"] += 1
    url = SEC_COMPANY_FACTS_URL.format(cik=cik)
    data = http_get_json(url, SEC_HEADERS, retries=3, timeout=30)

    payload = {"_not_found": True} if data is None else data
    atomic_write_json(cache_path, payload)
    return data


def choose_currency(
    years_by_currency: dict[str, set[str]],
    preferred_currency: str | None = None,
) -> str:
    """Pick preferred currency if available; else USD when well-represented and up to date."""
    if preferred_currency and preferred_currency in years_by_currency:
        return preferred_currency

    non_usd = {cur: yrs for cur, yrs in years_by_currency.items() if cur != "USD"}
    best_other_len = max((len(yrs) for yrs in non_usd.values()), default=0)
    multi_year_non_usd = {cur: yrs for cur, yrs in non_usd.items() if len(yrs) >= 3}
    best_other_max_year = max(
        (int(max(yrs)) for yrs in multi_year_non_usd.values()),
        default=0,
    )

    if "USD" in years_by_currency:
        usd_years = years_by_currency["USD"]
        usd_len = len(usd_years)
        usd_max_year = int(max(usd_years))
        if (usd_len >= 3 or usd_len >= best_other_len) and (
            not multi_year_non_usd or usd_max_year >= best_other_max_year - 1
        ):
            return "USD"

    return max(
        years_by_currency.keys(),
        key=lambda cur: (len(years_by_currency[cur]), max(years_by_currency[cur]), cur == "USD"),
    )


def collect_duration_candidates(
    facts_root: dict[str, Any],
    tag_priority: list[tuple[str, str]],
    positive_only: bool,
) -> tuple[
    dict[tuple[str, str], dict[str, dict[str, tuple[tuple[str, str, int, str], int]]]],
    dict[str, set[str]],
]:
    """Scan annual (330-385d) duration facts from 10-K/20-F/40-F filings."""
    candidates: dict[
        tuple[str, str],
        dict[str, dict[str, tuple[tuple[str, str, int, str], int]]],
    ] = {}
    years_by_currency: dict[str, set[str]] = {}

    for taxonomy, tag_name in tag_priority:
        taxonomy_dict = facts_root.get(taxonomy)
        if not isinstance(taxonomy_dict, dict):
            continue
        concept_obj = taxonomy_dict.get(tag_name)
        if not isinstance(concept_obj, dict):
            continue
        units = concept_obj.get("units")
        if not isinstance(units, dict):
            continue

        tag_key = (taxonomy, tag_name)
        for unit_name, entries in units.items():
            currency = unit_name.strip().upper()
            if not CURRENCY_CODE_RE.match(currency) or not isinstance(entries, list):
                continue

            for entry in entries:
                if not isinstance(entry, dict):
                    continue
                if entry.get("form") not in ALLOWED_FORMS:
                    continue

                start_date = parse_date(entry.get("start"))
                end_date = parse_date(entry.get("end"))
                if start_date is None or end_date is None:
                    continue

                duration_days = (end_date - start_date).days
                if duration_days < MIN_PERIOD_DAYS or duration_days > MAX_PERIOD_DAYS:
                    continue

                val = entry.get("val")
                if isinstance(val, bool) or not isinstance(val, (int, float)):
                    continue
                if positive_only and val <= 0:
                    continue

                # Shift end date by 15 days to align 52/53-week years and keep Jan-end FYs accurate.
                fiscal_year = str((end_date - datetime.timedelta(days=15)).year)
                filed = str(entry.get("filed") or "")
                end_str = end_date.isoformat()
                has_frame = 1 if entry.get("frame") else 0
                accn = str(entry.get("accn") or "")
                sort_key = (filed, end_str, has_frame, accn)
                rounded_val = int(round(val))

                tag_currency_map = candidates.setdefault(tag_key, {}).setdefault(currency, {})
                prev = tag_currency_map.get(fiscal_year)
                if prev is None or sort_key > prev[0]:
                    tag_currency_map[fiscal_year] = (sort_key, rounded_val)
                    years_by_currency.setdefault(currency, set()).add(fiscal_year)

    return candidates, years_by_currency


def select_revenue_year_value(
    year: str,
    currency: str,
    candidates: dict[
        tuple[str, str],
        dict[str, dict[str, tuple[tuple[str, str, int, str], int]]],
    ],
) -> int | None:
    """Select annual revenue for one year across tags with bank/insurer partial-ASC606 guard."""
    asc_entry = candidates.get(ASC606_TAG, {}).get(currency, {}).get(year)
    if asc_entry is not None:
        asc_val = asc_entry[1]
        for broader_tag in BROADER_TOPLINE_TAGS:
            broader_entry = candidates.get(broader_tag, {}).get(currency, {}).get(year)
            if broader_entry is not None and asc_val < 0.85 * broader_entry[1]:
                return broader_entry[1]
        return asc_val

    for tag_key in REVENUE_TAG_PRIORITY:
        entry = candidates.get(tag_key, {}).get(currency, {}).get(year)
        if entry is not None:
            return entry[1]
    return None


def extract_annual_revenues(
    facts_root: dict[str, Any],
) -> tuple[str | None, int | None, list[dict[str, Any]]]:
    """Extract up to 10 years of annual revenues."""
    candidates, years_by_currency = collect_duration_candidates(
        facts_root, REVENUE_TAG_PRIORITY, positive_only=True
    )
    if not years_by_currency:
        return None, None, []

    chosen_currency = choose_currency(years_by_currency)
    all_years = sorted(years_by_currency[chosen_currency])

    history: list[dict[str, Any]] = []
    for year in all_years:
        val = select_revenue_year_value(year, chosen_currency, candidates)
        if val is not None:
            history.append({"year": year, "value": val})

    if not history:
        return None, None, []

    history = history[-10:]
    return chosen_currency, history[-1]["value"], history


def extract_annual_net_income(
    facts_root: dict[str, Any],
    preferred_currency: str | None,
) -> tuple[str | None, int | None, list[dict[str, Any]]]:
    """Extract up to 10 years of annual net income (preserving loss/negative years)."""
    candidates, years_by_currency = collect_duration_candidates(
        facts_root, NET_INCOME_TAG_PRIORITY, positive_only=False
    )
    if not years_by_currency:
        return None, None, []

    chosen_currency = choose_currency(years_by_currency, preferred_currency=preferred_currency)
    all_years = sorted(years_by_currency[chosen_currency])

    history: list[dict[str, Any]] = []
    for year in all_years:
        for tag_key in NET_INCOME_TAG_PRIORITY:
            entry = candidates.get(tag_key, {}).get(chosen_currency, {}).get(year)
            if entry is not None:
                history.append({"year": year, "value": entry[1]})
                break

    if not history:
        return None, None, []

    history = history[-10:]
    return chosen_currency, history[-1]["value"], history


def extract_annual_dividends(
    facts_root: dict[str, Any],
    preferred_currency: str | None,
    latest_stmt_year: str | None,
) -> tuple[str | None, int | None, list[dict[str, Any]]]:
    """Extract up to 10 years of annual cash dividends paid (normalized to abs positive)."""
    candidates, years_by_currency = collect_duration_candidates(
        facts_root, DIVIDENDS_TAG_PRIORITY, positive_only=False
    )
    if not years_by_currency:
        return None, None, []

    if preferred_currency:
        if preferred_currency not in years_by_currency:
            return None, None, []
        chosen_currency = preferred_currency
    else:
        chosen_currency = choose_currency(years_by_currency)

    all_years = sorted(years_by_currency[chosen_currency])
    raw_by_year: dict[str, int] = {}
    for year in all_years:
        for tag_key in DIVIDENDS_TAG_PRIORITY:
            entry = candidates.get(tag_key, {}).get(chosen_currency, {}).get(year)
            if entry is not None:
                raw_by_year[year] = abs(entry[1])
                break

    positive_history = [
        {"year": year, "value": raw_by_year[year]}
        for year in sorted(raw_by_year.keys())
        if raw_by_year[year] > 0
    ][-10:]

    if not positive_history:
        return chosen_currency, None, []

    if latest_stmt_year is not None:
        if raw_by_year.get(latest_stmt_year) == 0:
            return chosen_currency, None, []
        try:
            if int(positive_history[-1]["year"]) < int(latest_stmt_year) - 1:
                return chosen_currency, None, []
        except ValueError:
            pass

    return chosen_currency, positive_history[-1]["value"], positive_history


def circular_month_distance(m1: int, m2: int) -> int:
    """Return shortest distance in months (0..6) on the 12-month calendar cycle."""
    diff = abs(m1 - m2)
    return min(diff, 12 - diff)


def infer_annual_fye_context(
    facts_root: dict[str, Any],
    preferred_currency: str | None,
) -> tuple[dict[str, str], int | None]:
    """Infer per-year annual period-end dates and canonical FYE month from 10-K/20-F duration facts."""
    duration_tags = [*REVENUE_TAG_PRIORITY, *NET_INCOME_TAG_PRIORITY]
    candidates, years_by_currency = collect_duration_candidates(
        facts_root, duration_tags, positive_only=False
    )
    if not years_by_currency:
        return {}, None

    chosen_currency = choose_currency(years_by_currency, preferred_currency=preferred_currency)
    annual_end_by_year: dict[str, str] = {}
    for year in sorted(years_by_currency[chosen_currency]):
        for tag_key in duration_tags:
            entry = candidates.get(tag_key, {}).get(chosen_currency, {}).get(year)
            if entry is not None:
                annual_end_by_year[year] = entry[0][1]
                break

    month_years: dict[int, set[str]] = {}
    for year, end_str in annual_end_by_year.items():
        end_date = parse_date(end_str)
        if end_date is None:
            continue
        shifted_month = (end_date - datetime.timedelta(days=15)).month
        month_years.setdefault(shifted_month, set()).add(year)

    canonical_fye_month: int | None = None
    if month_years:
        canonical_fye_month = max(
            month_years.keys(),
            key=lambda m: (len(month_years[m]), max(month_years[m]), m),
        )

    return annual_end_by_year, canonical_fye_month


def _score_instant_end_for_year(
    end_str: str,
    end_key: tuple[str, int, str],
    fiscal_year: str,
    annual_end_by_year: dict[str, str] | None,
    eff_fye_month: int | None,
) -> tuple[int, int, int, int, str, str, int, str]:
    """Score an instant balance-sheet date so canonical FYE dates beat quarterly footnote restatements."""
    end_date = datetime.date.fromisoformat(end_str)
    shifted_month = (end_date - datetime.timedelta(days=15)).month
    expected_end = (annual_end_by_year or {}).get(fiscal_year)
    expected_date = parse_date(expected_end) if expected_end else None

    exact_annual_match = 1 if (expected_end is not None and end_str == expected_end) else 0
    near_annual_match = (
        1 if (expected_date is not None and abs((end_date - expected_date).days) <= 7) else 0
    )

    ref_month = (
        (expected_date - datetime.timedelta(days=15)).month
        if expected_date is not None
        else eff_fye_month
    )
    dist = circular_month_distance(shifted_month, ref_month) if ref_month is not None else 0
    fye_month_match = 1 if (ref_month is not None and dist <= 1) else 0
    fye_month_closeness = -dist if ref_month is not None else 0

    filed, has_frame, accn = end_key
    return (
        exact_annual_match,
        near_annual_match,
        fye_month_match,
        fye_month_closeness,
        end_str,
        filed,
        has_frame,
        accn,
    )


def collect_instant_candidates(
    facts_root: dict[str, Any],
    tag_list: list[tuple[str, str]],
    annual_end_by_year: dict[str, str] | None = None,
    canonical_fye_month: int | None = None,
) -> tuple[
    dict[tuple[str, str], dict[str, dict[str, tuple[tuple[str, int, str], int]]]],
    dict[
        tuple[str, str],
        dict[str, dict[str, tuple[tuple[int, int, int, int, str, str, int, str], str, int]]],
    ],
    dict[str, set[str]],
]:
    """Scan instant period-end balance sheet facts from 10-K/20-F/40-F filings."""
    by_end: dict[
        tuple[str, str],
        dict[str, dict[str, tuple[tuple[str, int, str], int]]],
    ] = {}
    by_year: dict[
        tuple[str, str],
        dict[str, dict[str, tuple[tuple[int, int, int, int, str, str, int, str], str, int]]],
    ] = {}
    years_by_currency: dict[str, set[str]] = {}

    for tag_key in tag_list:
        taxonomy, tag_name = tag_key
        taxonomy_dict = facts_root.get(taxonomy)
        if not isinstance(taxonomy_dict, dict):
            continue
        concept_obj = taxonomy_dict.get(tag_name)
        if not isinstance(concept_obj, dict):
            continue
        units = concept_obj.get("units")
        if not isinstance(units, dict):
            continue

        for unit_name, entries in units.items():
            currency = unit_name.strip().upper()
            if not CURRENCY_CODE_RE.match(currency) or not isinstance(entries, list):
                continue

            for entry in entries:
                if not isinstance(entry, dict):
                    continue
                if entry.get("form") not in ALLOWED_FORMS:
                    continue
                if entry.get("start"):
                    continue

                end_date = parse_date(entry.get("end"))
                if end_date is None:
                    continue

                val = entry.get("val")
                if isinstance(val, bool) or not isinstance(val, (int, float)):
                    continue

                end_str = end_date.isoformat()
                filed = str(entry.get("filed") or "")
                has_frame = 1 if entry.get("frame") else 0
                accn = str(entry.get("accn") or "")
                rounded_val = int(round(val))

                end_key = (filed, has_frame, accn)
                end_map = by_end.setdefault(tag_key, {}).setdefault(currency, {})
                prev_end = end_map.get(end_str)
                if prev_end is None or end_key > prev_end[0]:
                    end_map[end_str] = (end_key, rounded_val)

    eff_fye_month = canonical_fye_month
    if eff_fye_month is None:
        bs_month_years: dict[int, set[str]] = {}
        for primary_tag in (*ASSETS_TAG_PRIORITY, *LIABILITIES_DIRECT_TAGS):
            for cur_map in by_end.get(primary_tag, {}).values():
                for end_str in cur_map:
                    end_date = datetime.date.fromisoformat(end_str)
                    fiscal_year = str((end_date - datetime.timedelta(days=15)).year)
                    shifted_month = (end_date - datetime.timedelta(days=15)).month
                    bs_month_years.setdefault(shifted_month, set()).add(fiscal_year)
        if bs_month_years:
            eff_fye_month = max(
                bs_month_years.keys(),
                key=lambda m: (len(bs_month_years[m]), max(bs_month_years[m]), m),
            )

    for tag_key, cur_dict in by_end.items():
        for currency, end_map in cur_dict.items():
            year_map = by_year.setdefault(tag_key, {}).setdefault(currency, {})
            cur_years = years_by_currency.setdefault(currency, set())
            for end_str, (end_key, rounded_val) in end_map.items():
                end_date = datetime.date.fromisoformat(end_str)
                fiscal_year = str((end_date - datetime.timedelta(days=15)).year)
                year_key = _score_instant_end_for_year(
                    end_str,
                    end_key,
                    fiscal_year,
                    annual_end_by_year,
                    eff_fye_month,
                )
                prev_year = year_map.get(fiscal_year)
                if prev_year is None or year_key > prev_year[0]:
                    year_map[fiscal_year] = (year_key, end_str, rounded_val)
                cur_years.add(fiscal_year)

    return by_end, by_year, years_by_currency


def get_instant_at_end(
    by_end: dict[tuple[str, str], dict[str, dict[str, tuple[tuple[str, int, str], int]]]],
    tag_key: tuple[str, str],
    currency: str,
    end_str: str,
) -> int | None:
    """Return deduplicated instant value for exact (tag, currency, end_str)."""
    hit = by_end.get(tag_key, {}).get(currency, {}).get(end_str)
    return hit[1] if hit is not None else None


def get_equity_at_end(
    by_end: dict[tuple[str, str], dict[str, dict[str, tuple[tuple[str, int, str], int]]]],
    currency: str,
    end_str: str,
) -> int | None:
    """Resolve total equity at an exact period-end date using priority order."""
    eq_with_nci = get_instant_at_end(by_end, EQUITY_WITH_NCI_TAG, currency, end_str)
    if eq_with_nci is not None:
        return eq_with_nci

    eq_parent = get_instant_at_end(by_end, EQUITY_PARENT_TAG, currency, end_str)
    if eq_parent is not None:
        nci = get_instant_at_end(by_end, MINORITY_INTEREST_TAG, currency, end_str)
        return eq_parent + (nci if nci is not None else 0)

    partners_cap = get_instant_at_end(by_end, PARTNERS_CAPITAL_TAG, currency, end_str)
    if partners_cap is not None:
        return partners_cap

    return get_instant_at_end(by_end, IFRS_EQUITY_TAG, currency, end_str)


def extract_balance_sheet_metrics(
    facts_root: dict[str, Any],
    preferred_currency: str | None,
) -> tuple[
    str | None,
    int | None,
    list[dict[str, Any]],
    int | None,
    list[dict[str, Any]],
]:
    """Extract up to 10 years of period-end Total Assets and Total Liabilities."""
    annual_end_by_year, canonical_fye_month = infer_annual_fye_context(
        facts_root, preferred_currency
    )
    by_end, by_year, _ = collect_instant_candidates(
        facts_root,
        BALANCE_SHEET_SCAN_TAGS,
        annual_end_by_year=annual_end_by_year,
        canonical_fye_month=canonical_fye_month,
    )

    # Determine currency from Assets or Direct Liabilities first, matching preferred_currency.
    primary_years_by_cur: dict[str, set[str]] = {}
    for tag_key in (*ASSETS_TAG_PRIORITY, *LIABILITIES_DIRECT_TAGS):
        for cur, year_map in by_year.get(tag_key, {}).items():
            primary_years_by_cur.setdefault(cur, set()).update(year_map.keys())

    if not primary_years_by_cur:
        return None, None, [], None, []

    chosen_currency = choose_currency(primary_years_by_cur, preferred_currency=preferred_currency)

    # 1. Total Assets
    assets_years: set[str] = set()
    for tag_key in ASSETS_TAG_PRIORITY:
        assets_years.update(by_year.get(tag_key, {}).get(chosen_currency, {}).keys())

    assets_by_year: dict[str, tuple[str, int]] = {}
    for year in sorted(assets_years):
        for tag_key in ASSETS_TAG_PRIORITY:
            hit = by_year.get(tag_key, {}).get(chosen_currency, {}).get(year)
            if hit is not None and hit[2] > 0:
                assets_by_year[year] = (hit[1], hit[2])
                break

    assets_history = [
        {"year": y, "value": assets_by_year[y][1]} for y in sorted(assets_by_year.keys())
    ][-10:]
    latest_assets = assets_history[-1]["value"] if assets_history else None

    # 2. Total Liabilities (Tier 1: direct, Tier 2: current+noncurrent, Tier 3: Assets - Equity)
    candidate_years: set[str] = set(assets_by_year.keys())
    for tag_key in LIABILITIES_DIRECT_TAGS:
        candidate_years.update(by_year.get(tag_key, {}).get(chosen_currency, {}).keys())
    for cur_tag, noncur_tag in LIABILITIES_PAIR_TAGS:
        cur_years = set(by_year.get(cur_tag, {}).get(chosen_currency, {}).keys())
        noncur_years = set(by_year.get(noncur_tag, {}).get(chosen_currency, {}).keys())
        candidate_years.update(cur_years & noncur_years)

    liabilities_by_year: dict[str, int] = {}
    for year in sorted(candidate_years):
        asset_info = assets_by_year.get(year)
        target_end = asset_info[0] if asset_info is not None else None
        liab_val: int | None = None

        # Tier 1: Direct Liabilities
        for tag_key in LIABILITIES_DIRECT_TAGS:
            if target_end is not None:
                direct = get_instant_at_end(by_end, tag_key, chosen_currency, target_end)
            else:
                hit = by_year.get(tag_key, {}).get(chosen_currency, {}).get(year)
                direct = hit[2] if hit is not None else None
            if direct is not None and direct >= 0:
                liab_val = direct
                break

        # Tier 2: Current + Noncurrent Liabilities on matching period-end date
        if liab_val is None:
            for cur_tag, noncur_tag in LIABILITIES_PAIR_TAGS:
                if target_end is not None:
                    cur_v = get_instant_at_end(by_end, cur_tag, chosen_currency, target_end)
                    noncur_v = get_instant_at_end(by_end, noncur_tag, chosen_currency, target_end)
                    if cur_v is not None and noncur_v is not None and (cur_v + noncur_v) >= 0:
                        liab_val = cur_v + noncur_v
                        break
                else:
                    cur_ends = {
                        end_s: val
                        for end_s, (_, val) in by_end.get(cur_tag, {}).get(chosen_currency, {}).items()
                        if str((datetime.date.fromisoformat(end_s) - datetime.timedelta(days=15)).year)
                        == year
                    }
                    noncur_ends = by_end.get(noncur_tag, {}).get(chosen_currency, {})
                    common_ends = [
                        end_s for end_s in cur_ends if end_s in noncur_ends
                    ]
                    if common_ends:
                        cur_end_map = by_end.get(cur_tag, {}).get(chosen_currency, {})
                        best_end = max(
                            common_ends,
                            key=lambda es: _score_instant_end_for_year(
                                es,
                                cur_end_map.get(es, (("", 0, ""), 0))[0],
                                year,
                                annual_end_by_year,
                                canonical_fye_month,
                            ),
                        )
                        total_pair = cur_ends[best_end] + noncur_ends[best_end][1]
                        if total_pair >= 0:
                            liab_val = total_pair
                            break

        # Tier 3: Accounting equation (Assets - Equity) on exact same end date
        if liab_val is None and asset_info is not None:
            asset_end, asset_val = asset_info
            equity_val = get_equity_at_end(by_end, chosen_currency, asset_end)
            if equity_val is not None:
                computed = asset_val - equity_val
                if computed >= 0:
                    liab_val = computed

        if liab_val is not None:
            liabilities_by_year[year] = liab_val

    liabilities_history = [
        {"year": y, "value": liabilities_by_year[y]} for y in sorted(liabilities_by_year.keys())
    ][-10:]
    latest_liabilities = liabilities_history[-1]["value"] if liabilities_history else None

    return (
        chosen_currency,
        latest_assets,
        assets_history,
        latest_liabilities,
        liabilities_history,
    )


def extract_all_financials(facts_json: dict[str, Any]) -> dict[str, Any]:
    """Extract Revenue, Net Income, Total Assets, Total Liabilities, and Cash Dividends."""
    empty_result: dict[str, Any] = {
        "currency": None,
        "latestRevenue": None,
        "revenueHistory": [],
        "latestNetIncome": None,
        "netIncomeHistory": [],
        "latestTotalAssets": None,
        "assetsHistory": [],
        "latestTotalLiabilities": None,
        "liabilitiesHistory": [],
        "latestDividendsPaid": None,
        "dividendsHistory": [],
    }
    facts_root = facts_json.get("facts")
    if not isinstance(facts_root, dict):
        return empty_result

    rev_currency, latest_rev, rev_history = extract_annual_revenues(facts_root)
    ni_currency, latest_ni, ni_history = extract_annual_net_income(
        facts_root, preferred_currency=rev_currency
    )
    bs_pref_cur = rev_currency or ni_currency
    bs_currency, latest_assets, assets_history, latest_liab, liab_history = (
        extract_balance_sheet_metrics(facts_root, preferred_currency=bs_pref_cur)
    )

    unified_currency = rev_currency or ni_currency or bs_currency

    # Re-align Net Income if Revenue was missing and Balance Sheet had preferred USD vs NI.
    if rev_currency is None and unified_currency and ni_currency and ni_currency != unified_currency:
        ni_currency, latest_ni, ni_history = extract_annual_net_income(
            facts_root, preferred_currency=unified_currency
        )

    stmt_years = [
        h[-1]["year"]
        for h in (rev_history, ni_history, assets_history)
        if h
    ]
    latest_stmt_year = max(stmt_years) if stmt_years else None
    div_currency, latest_div, div_history = extract_annual_dividends(
        facts_root,
        preferred_currency=unified_currency,
        latest_stmt_year=latest_stmt_year,
    )
    if unified_currency is None and div_currency is not None:
        unified_currency = div_currency

    return {
        "currency": unified_currency,
        "latestRevenue": latest_rev,
        "revenueHistory": rev_history,
        "latestNetIncome": latest_ni,
        "netIncomeHistory": ni_history,
        "latestTotalAssets": latest_assets,
        "assetsHistory": assets_history,
        "latestTotalLiabilities": latest_liab,
        "liabilitiesHistory": liab_history,
        "latestDividendsPaid": latest_div,
        "dividendsHistory": div_history,
    }


def format_compact_money(value: int | None, currency: str | None) -> str:
    """Format monetary value compactly for terminal verification output."""
    if value is None:
        return "-"
    sign = "-" if value < 0 else ""
    abs_val = abs(value)
    prefix = "$" if not currency or currency == "USD" else f"{currency} "
    if abs_val >= 1_000_000_000_000:
        return f"{sign}{prefix}{abs_val / 1_000_000_000_000:.2f}T"
    if abs_val >= 1_000_000_000:
        return f"{sign}{prefix}{abs_val / 1_000_000_000:.2f}B"
    if abs_val >= 1_000_000:
        return f"{sign}{prefix}{abs_val / 1_000_000:.2f}M"
    return f"{sign}{prefix}{abs_val:,}"


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Build US equity market-cap and 10-year financial screener JSON."
    )
    parser.add_argument(
        "--limit",
        type=int,
        default=0,
        help="Maximum number of top market-cap stocks to process (0 = all stocks, default: 0).",
    )
    parser.add_argument(
        "--refresh-cache",
        action="store_true",
        help="Ignore cached SEC files and re-fetch from SEC.",
    )
    parser.add_argument(
        "--fetch-sec",
        action="store_true",
        help="Allow fetching missing CIK companyfacts from SEC HTTP even when cache exists.",
    )
    parser.add_argument(
        "--output",
        type=str,
        default="public/data/revenue_screener.json",
        help="Output JSON file path (default: public/data/revenue_screener.json).",
    )
    args = parser.parse_args()

    if args.limit < 0:
        raise ValueError("--limit must be 0 (all) or a positive integer.")

    output_path = Path(args.output)
    has_sec_cache = CACHE_DIR.exists() and any(CACHE_DIR.glob("*.json"))
    allow_sec_fetch = args.refresh_cache or args.fetch_sec or not has_sec_cache

    print("[1/3] Loading Nasdaq stock list...", flush=True)
    all_stocks, nasdaq_source = fetch_nasdaq_stocks(output_path)
    target_stocks = all_stocks if args.limit == 0 else all_stocks[: args.limit]
    print(
        f"  -> Source: {nasdaq_source} | Valid stocks (marketCap > 0): {len(all_stocks):,} | "
        f"Processing: {len(target_stocks):,}",
        flush=True,
    )

    print("[2/3] Loading SEC ticker-to-CIK mapping...", flush=True)
    exact_map, base_map, cik_source = build_sec_cik_lookup(args.refresh_cache)
    print(
        f"  -> Source: {cik_source} | SEC ticker variants indexed: {len(exact_map):,}",
        flush=True,
    )

    mode_label = "SEC HTTP enabled" if allow_sec_fetch else "100% local cache only (0 SEC HTTP)"
    print(f"[3/3] Extracting 10-year annual financials ({mode_label})...", flush=True)

    stats = {"cache_hits": 0, "sec_requests": 0, "cache_misses_skipped": 0, "errors": 0}
    cik_matched = 0
    rev_extracted = 0
    ni_extracted = 0
    assets_extracted = 0
    liab_extracted = 0
    div_extracted = 0
    cik_extracted_cache: dict[str, dict[str, Any]] = {}
    output_stocks: list[dict[str, Any]] = []
    extract_start = time.monotonic()
    total_target = len(target_stocks)
    progress_step = 500 if total_target >= 500 else 25

    for idx, stock in enumerate(target_stocks, start=1):
        ticker = stock["ticker"]
        cik: str | None = None
        financials: dict[str, Any] = {
            "currency": None,
            "latestRevenue": None,
            "revenueHistory": [],
            "latestNetIncome": None,
            "netIncomeHistory": [],
            "latestTotalAssets": None,
            "assetsHistory": [],
            "latestTotalLiabilities": None,
            "liabilitiesHistory": [],
            "latestDividendsPaid": None,
            "dividendsHistory": [],
        }

        try:
            cik = resolve_cik(ticker, stock["rawSymbol"], stock["company"], exact_map, base_map)
            if cik is not None:
                cik_matched += 1
                if cik in cik_extracted_cache:
                    financials = cik_extracted_cache[cik]
                else:
                    facts = fetch_sec_company_facts(
                        cik, args.refresh_cache, allow_sec_fetch, stats
                    )
                    if facts:
                        financials = extract_all_financials(facts)
                    cik_extracted_cache[cik] = financials
        except Exception as exc:  # noqa: BLE001
            stats["errors"] += 1
            print(f"  [WARN] Error processing {ticker} (CIK {cik}): {exc}", flush=True)

        if financials["revenueHistory"]:
            rev_extracted += 1
        if financials["netIncomeHistory"]:
            ni_extracted += 1
        if financials["assetsHistory"]:
            assets_extracted += 1
        if financials["liabilitiesHistory"]:
            liab_extracted += 1
        if financials["dividendsHistory"]:
            div_extracted += 1

        output_stocks.append(
            {
                "rank": idx,
                "ticker": ticker,
                "company": stock["company"],
                "marketCap": stock["marketCap"],
                "price": stock["price"],
                "per": None,
                "dividendYield": None,
                "country": stock["country"],
                "sector": stock["sector"],
                "industry": stock["industry"],
                "currency": financials["currency"],
                "latestRevenue": financials["latestRevenue"],
                "revenueHistory": financials["revenueHistory"],
                "latestNetIncome": financials["latestNetIncome"],
                "netIncomeHistory": financials["netIncomeHistory"],
                "latestTotalAssets": financials["latestTotalAssets"],
                "assetsHistory": financials["assetsHistory"],
                "latestTotalLiabilities": financials["latestTotalLiabilities"],
                "liabilitiesHistory": financials["liabilitiesHistory"],
                "latestDividendsPaid": financials["latestDividendsPaid"],
                "dividendsHistory": financials["dividendsHistory"],
            }
        )

        if idx % progress_step == 0 or idx == total_target:
            elapsed = int(time.monotonic() - extract_start)
            mm, ss = divmod(elapsed, 60)
            pct = (idx / total_target * 100) if total_target else 100.0
            print(
                f"  -> Progress: {idx:,}/{total_target:,} ({pct:.1f}%) | "
                f"Cache hits: {stats['cache_hits']:,} | SEC HTTP: {stats['sec_requests']:,} | "
                f"Errors: {stats['errors']} | Elapsed: {mm:02d}:{ss:02d}",
                flush=True,
            )

    result_payload = {
        "updatedAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "totalCount": len(output_stocks),
        "stocks": output_stocks,
    }
    atomic_write_json(output_path, result_payload, compact=True)

    total = len(output_stocks)
    total_elapsed = int(time.monotonic() - extract_start)
    em, es = divmod(total_elapsed, 60)

    def pct_str(count: int) -> str:
        return f"{count:,}/{total:,} ({(count / total * 100) if total else 0.0:.1f}%)"

    print("\n=== Extraction Summary ===")
    print(f"Output saved       : {output_path}")
    print(f"Processed stocks   : {total:,}")
    print(f"CIK matched        : {pct_str(cik_matched)}")
    print(f"Revenue            : {pct_str(rev_extracted)}")
    print(f"Net Income         : {pct_str(ni_extracted)}")
    print(f"Total Assets       : {pct_str(assets_extracted)}")
    print(f"Total Liabilities  : {pct_str(liab_extracted)}")
    print(f"Dividends Paid     : {pct_str(div_extracted)}")
    print(
        f"Errors: {stats['errors']} | Skipped cache misses: {stats['cache_misses_skipped']} | "
        f"Elapsed: {em:02d}:{es:02d}"
    )

    sample_tickers = {"AAPL", "NVDA", "GOOGL", "MSFT", "AMZN", "JPM", "BRK.B"}
    print("\n=== Key Companies Verification ===")
    for s in output_stocks:
        if s["ticker"] in sample_tickers:
            cur = s["currency"]
            print(
                f"#{s['rank']:2d} {s['ticker']:5s} ({cur or '-'}) | "
                f"Rev={format_compact_money(s['latestRevenue'], cur)} ({len(s['revenueHistory'])}y) | "
                f"NI={format_compact_money(s['latestNetIncome'], cur)} ({len(s['netIncomeHistory'])}y) | "
                f"Assets={format_compact_money(s['latestTotalAssets'], cur)} ({len(s['assetsHistory'])}y) | "
                f"Liab={format_compact_money(s['latestTotalLiabilities'], cur)} ({len(s['liabilitiesHistory'])}y)"
            )

    neg_samples = [
        s
        for s in output_stocks[:200]
        if s["latestNetIncome"] is not None
        and s["latestNetIncome"] < 0
        and len(s["netIncomeHistory"]) >= 5
    ][:5]
    print("\n=== Top-200 Negative Net Income Samples ===")
    for s in neg_samples:
        cur = s["currency"]
        print(
            f"#{s['rank']:3d} {s['ticker']:6s} ({s['company']}) | "
            f"Latest NI={format_compact_money(s['latestNetIncome'], cur)} | "
            f"History={[(p['year'], format_compact_money(p['value'], cur)) for p in s['netIncomeHistory'][-5:]]}"
        )


if __name__ == "__main__":
    main()
