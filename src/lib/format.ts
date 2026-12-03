export function getCurrencyPrefix(currency?: string | null): string {
  if (!currency || currency === "USD") return "$";
  if (currency === "EUR") return "€";
  if (currency === "GBP") return "£";
  if (currency === "JPY") return "¥";
  if (currency === "KRW") return "₩";
  return `${currency} `;
}

function formatKoreanScale(value: number, prefix: string): string {
  if (value === 0) return `${prefix}0`;
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);

  if (abs >= 1e12) {
    const scaled = abs / 1e12;
    if (scaled >= 100) {
      return `${sign}${prefix}${new Intl.NumberFormat("en-US").format(
        Math.round(scaled)
      )}조`;
    }
    return `${sign}${prefix}${scaled.toFixed(2)}조`;
  }

  if (abs >= 1e8) {
    const scaled = abs / 1e8;
    if (scaled >= 100) {
      return `${sign}${prefix}${new Intl.NumberFormat("en-US").format(
        Math.round(scaled)
      )}억`;
    }
    return `${sign}${prefix}${Number(scaled.toFixed(1))}억`;
  }

  if (abs >= 1e4) {
    const scaled = abs / 1e4;
    if (scaled >= 100) {
      return `${sign}${prefix}${new Intl.NumberFormat("en-US").format(
        Math.round(scaled)
      )}만`;
    }
    return `${sign}${prefix}${Number(scaled.toFixed(1))}만`;
  }

  return `${sign}${prefix}${new Intl.NumberFormat("en-US").format(
    Math.round(abs)
  )}`;
}

export function formatMarketCap(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "-";
  return formatKoreanScale(value, "$");
}

export function formatPrice(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return "-";
  const sign = value < 0 ? "-" : "";
  return `${sign}$${new Intl.NumberFormat("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(Math.abs(value))}`;
}

export function formatRevenue(
  value: number | null,
  currency?: string | null
): string {
  if (value === null || !Number.isFinite(value)) return "-";
  const prefix = getCurrencyPrefix(currency);
  return formatKoreanScale(value, prefix);
}

export const formatFinancialMetric = formatRevenue;

export function formatAxisRevenue(
  value: number,
  currency?: string | null
): string {
  const prefix = getCurrencyPrefix(currency);
  if (!Number.isFinite(value) || value === 0) return `${prefix}0`;
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);

  if (abs >= 1e12) {
    const num = Number((abs / 1e12).toFixed(2));
    return `${sign}${prefix}${new Intl.NumberFormat("en-US", {
      maximumFractionDigits: 2,
    }).format(num)}조`;
  }
  if (abs >= 1e8) {
    const num = Number((abs / 1e8).toFixed(1));
    return `${sign}${prefix}${new Intl.NumberFormat("en-US", {
      maximumFractionDigits: 1,
    }).format(num)}억`;
  }
  if (abs >= 1e4) {
    const num = Number((abs / 1e4).toFixed(1));
    return `${sign}${prefix}${new Intl.NumberFormat("en-US", {
      maximumFractionDigits: 1,
    }).format(num)}만`;
  }
  return `${sign}${prefix}${new Intl.NumberFormat("en-US").format(
    Math.round(abs)
  )}`;
}

export const formatAxisMetric = formatAxisRevenue;

export function formatExactRevenue(
  value: number,
  currency?: string | null
): string {
  const prefix = getCurrencyPrefix(currency);
  if (value === 0) return `${prefix}0`;
  const sign = value < 0 ? "-" : "";
  return `${sign}${prefix}${new Intl.NumberFormat("en-US").format(
    Math.round(Math.abs(value))
  )}`;
}

export const formatExactMetric = formatExactRevenue;

export function formatUpdatedAt(isoString: string): string {
  const parsed = new Date(isoString);
  if (Number.isNaN(parsed.getTime())) return isoString;
  return new Intl.DateTimeFormat("ko-KR", {
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(parsed);
}
