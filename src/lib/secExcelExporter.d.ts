export function exportSecExcel(params: {
  ticker: string;
  apiKey?: string;
  userEmail?: string;
}): Promise<Response>;
