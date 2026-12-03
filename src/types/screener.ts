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
}

export interface ScreenerData {
  updatedAt: string;
  totalCount: number;
  stocks: StockItem[];
}
