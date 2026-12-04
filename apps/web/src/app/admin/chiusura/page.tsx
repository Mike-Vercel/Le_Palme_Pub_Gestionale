import type { Metadata } from "next";
import { Suspense } from "react";
import { DayClose } from "@/components/admin/day-close/day-close";
import { Skeleton } from "@/components/ui/feedback";
import { requireStaffPage } from "@/server/auth/session";
import { dayCloseScreen } from "@/server/services/admin/day-close";

export const metadata: Metadata = { title: "Chiusura di giornata" };

async function Screen() {
  await requireStaffPage("/admin/chiusura", "day:close");
  return <DayClose initial={await dayCloseScreen()} />;
}

export default function DayClosePage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4 p-4 lg:p-8">
          <Skeleton className="h-10 w-72" />
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Skeleton className="h-24 rounded-2xl" />
            <Skeleton className="h-24 rounded-2xl" />
            <Skeleton className="h-24 rounded-2xl" />
            <Skeleton className="h-24 rounded-2xl" />
          </div>
          <Skeleton className="h-96 rounded-2xl" />
        </div>
      }
    >
      <Screen />
    </Suspense>
  );
}
