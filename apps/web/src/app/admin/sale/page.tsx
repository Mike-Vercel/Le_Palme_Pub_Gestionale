import type { Metadata } from "next";
import { Suspense } from "react";
import { TablesManager } from "@/components/admin/tables/tables-manager";
import { Skeleton } from "@/components/ui/feedback";
import { requireStaffPage } from "@/server/auth/session";
import { listRooms } from "@/server/services/admin/tables";

export const metadata: Metadata = { title: "Sale e tavoli" };

async function Manager() {
  await requireStaffPage("/admin/sale", "tables:manage");
  return <TablesManager initial={await listRooms()} />;
}

export default function TablesPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4 p-8">
          <Skeleton className="h-10 w-64" />
          <Skeleton className="h-48 rounded-2xl" />
          <Skeleton className="h-48 rounded-2xl" />
        </div>
      }
    >
      <Manager />
    </Suspense>
  );
}
