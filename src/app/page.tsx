import fs from "node:fs/promises";
import path from "node:path";
import ScreenerClient from "@/components/ScreenerClient";
import type { ScreenerData } from "@/types/screener";

async function loadScreenerData(): Promise<ScreenerData | null> {
  const filePath = path.join(
    process.cwd(),
    "public",
    "data",
    "revenue_screener.json"
  );
  try {
    const raw = await fs.readFile(filePath, "utf-8");
    return JSON.parse(raw) as ScreenerData;
  } catch {
    return null;
  }
}

export default async function HomePage() {
  const data = await loadScreenerData();

  if (!data) {
    return (
      <main className="mx-auto max-w-3xl px-6 py-20 text-center">
        <h1 className="text-xl font-semibold text-slate-900">
          스크리너 데이터를 찾을 수 없습니다
        </h1>
        <p className="mt-2 text-sm text-slate-600">
          터미널에서{" "}
          <code className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-800">
            python scripts/build_revenue_data.py --limit 0
          </code>{" "}
          명령을 실행해{" "}
          <code className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-800">
            public/data/revenue_screener.json
          </code>{" "}
          파일을 생성해 주세요.
        </p>
      </main>
    );
  }

  return <ScreenerClient data={data} />;
}
