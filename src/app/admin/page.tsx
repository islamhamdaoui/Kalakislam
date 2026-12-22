import { AdminClient } from "@/components/admin/AdminClient";

export const dynamic = "force-dynamic";
export const metadata = { title: "لوحة الإدارة — تحدّي" };

export default function AdminPage() {
  return <AdminClient />;
}
