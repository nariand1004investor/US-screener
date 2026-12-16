import type { Metadata } from "next";
import "pretendard/dist/web/variable/pretendardvariable-dynamic-subset.css";
import VisitTracker from "@/components/VisitTracker";
import "./globals.css";

export const metadata: Metadata = {
  title: "미국 상장기업 스크리너",
  description:
    "시가총액 순 미국 전체 상장기업 목록 및 10년 재무지표 차트·재무제표 엑셀 다운로드",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ko">
      <body className="min-h-screen bg-white text-slate-900 antialiased">
        <VisitTracker />
        {children}
      </body>
    </html>
  );
}
