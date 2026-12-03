export function exportSecExcel(params: {
  ticker: string;
  apiKey?: string;
  userEmail?: string;
  language?: "en" | "ko";
}): Promise<Response>;
