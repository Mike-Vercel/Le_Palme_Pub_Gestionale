import type { Metadata } from "next";
import { Suspense } from "react";
import { OpenTabs } from "@/components/admin/tabs/open-tabs";
import { Skeleton } from "@/components/ui/feedback";
import { requireStaffPage } from "@/server/auth/session";
import { listRooms } from "@/server/services/admin/tables";
import { listOpenTabs } from "@/server/services/orders/tabs";

export const metadata: Metadata = { title: "Conti aperti" };

async function Screen() {
  await requireStaffPage("/admin/conti", "orders:manage");
  const [tabs, rooms] = await Promise.all([listOpenTabs(), listRooms()]);
  return <OpenTabs initial={tabs} rooms={rooms} />;
}

export default function OpenTabsPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4 p-4 lg:p-8">
          <Skeleton className="h-10 w-56" />
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            <Skeleton className="h-24 rounded-2xl" />
            <Skeleton className="h-24 rounded-2xl" />
            <Skeleton className="h-24 rounded-2xl" />
          </div>
        </div>
      }
    >
      <Screen />
    </Suspense>
  );
}
