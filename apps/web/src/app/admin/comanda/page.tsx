import type { Metadata } from "next";
import { Suspense } from "react";
import { NewOrder } from "@/components/admin/comanda/new-order";
import { Skeleton } from "@/components/ui/feedback";
import { requireStaffPage } from "@/server/auth/session";
import { staffMenu } from "@/server/services/orders/staff";

export const metadata: Metadata = { title: "Nuova comanda" };

async function Screen() {
  await requireStaffPage("/admin/comanda", "orders:manage");
  return <NewOrder initial={await staffMenu()} />;
}

export default function NewOrderPage() {
  return (
    <Suspense
      fallback={
        <div className="space-y-4 p-4 lg:p-8">
          <Skeleton className="h-10 w-56" />
          <Skeleton className="h-40 rounded-2xl" />
          <Skeleton className="h-96 rounded-2xl" />
        </div>
      }
    >
      <Screen />
    </Suspense>
  );
}
