"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ShieldCheck } from "lucide-react";

interface BadgeData {
  today: {
    unique_visitors: number;
    excel_downloads: number;
  };
  total: {
    unique_visitors: number;
    excel_downloads: number;
  };
}

export default function AdminSecretBadge() {
  const [badge, setBadge] = useState<BadgeData | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/admin/stats?mode=badge", {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
    })
      .then((res) => {
        if (!res.ok) return null;
        return res.json() as Promise<BadgeData>;
      })
      .then((data) => {
        if (!cancelled && data && data.today && data.total) {
          setBadge(data);
        }
      })
      .catch(() => {
        // Silently ignore errors for unauthenticated visitors.
      });

    return () => {
      cancelled = true;
    };
  }, []);

  if (!badge) return null;

  return (
    <Link
      href="/admin"
      title="관리자 통계 대시보드 열기"
      className="inline-flex items-center gap-1.5 rounded-full border border-[#1d68b8]/30 bg-[#f1f6fc] px-2.5 py-0.5 text-[11px] font-medium text-[#1d68b8] whitespace-nowrap transition-colors hover:border-[#1d68b8] hover:bg-[#e3eefb]"
    >
      <ShieldCheck className="h-3 w-3 shrink-0" />
      <span className="tabular-nums">
        관리자 · 오늘 방문{" "}
        <strong>{badge.today.unique_visitors.toLocaleString()}</strong> (누적{" "}
        {badge.total.unique_visitors.toLocaleString()}) · 다운{" "}
        <strong>{badge.today.excel_downloads.toLocaleString()}</strong> (누적{" "}
        {badge.total.excel_downloads.toLocaleString()})
      </span>
    </Link>
  );
}
