"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

const VISIT_SESSION_KEY = "us_screener_visit_tracked_v1";

function getClientKstDate(): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Seoul",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

export default function VisitTracker() {
  const pathname = usePathname();

  useEffect(() => {
    if (!pathname || pathname.startsWith("/admin")) return;

    const todayKey = getClientKstDate();
    try {
      if (window.sessionStorage.getItem(VISIT_SESSION_KEY) === todayKey) {
        return;
      }
      window.sessionStorage.setItem(VISIT_SESSION_KEY, todayKey);
    } catch {
      // Proceed even if sessionStorage is unavailable.
    }

    fetch("/api/analytics/visit", {
      method: "POST",
      keepalive: true,
    }).catch(() => {
      // Analytics must never interrupt normal browsing.
    });
  }, [pathname]);

  return null;
}
