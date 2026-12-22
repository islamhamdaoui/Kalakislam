import { Suspense } from "react";
import { JoinClient } from "@/components/JoinClient";

export const dynamic = "force-dynamic";

export default function JoinPage() {
  return (
    <main className="app-shell">
      <Suspense fallback={<div className="skeleton mt-10 h-64 w-full" />}>
        <JoinClient />
      </Suspense>
    </main>
  );
}
