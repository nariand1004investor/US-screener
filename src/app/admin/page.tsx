import type { Metadata } from "next";
import { cookies } from "next/headers";
import AdminDashboard from "@/components/AdminDashboard";
import { ADMIN_COOKIE_NAME, verifyAdminToken } from "@/lib/adminAuth";

export const metadata: Metadata = {
  title: "US Screener 관리자 통계",
  robots: {
    index: false,
    follow: false,
  },
};

export const dynamic = "force-dynamic";

export default async function AdminPage() {
  const cookieStore = await cookies();
  const token = cookieStore.get(ADMIN_COOKIE_NAME)?.value;
  const isAuthenticated = verifyAdminToken(token);

  return <AdminDashboard initialAuthenticated={isAuthenticated} />;
}
