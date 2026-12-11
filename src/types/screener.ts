export interface MetricPoint {
  year: string;
  value: number;
}

export type RevenuePoint = MetricPoint;

export interface CompanyDescription {
  summary: string;
  coreBusiness: string;
}

export type CompanyDescriptionsMap = Record<string, CompanyDescription>;

export interface StockItem {
  rank: number;
  ticker: string;
  company: string;
  marketCap: number;
  price: number | null;
  per?: number | null;
  dividendYield?: number | null;
  country: string;
  sector: string;
  industry: string;
  currency: string | null;
  latestRevenue: number | null;
  revenueHistory: MetricPoint[];
  latestNetIncome: number | null;
  netIncomeHistory: MetricPoint[];
  latestTotalAssets: number | null;
  assetsHistory: MetricPoint[];
  latestTotalLiabilities: number | null;
  liabilitiesHistory: MetricPoint[];
  latestDividendsPaid?: number | null;
  dividendsHistory?: MetricPoint[];
}

export type PriceHistoryTuple = [string, (number | null)[]];

export interface PriceHistoryPayload {
  updatedAt: string;
  data: Record<string, PriceHistoryTuple>;
}

export interface ScreenerData {
  updatedAt: string;
  fxUpdatedAt?: string | null;
  fxRates?: Record<string, number>;
  totalCount: number;
  stocks: StockItem[];
}
