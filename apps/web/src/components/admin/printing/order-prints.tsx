"use client";

import type { PrintJobDTO } from "@lepalme/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Printer, RotateCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toaster";
import { ApiError, api } from "@/lib/api";
import { formatOrderDate } from "@/lib/dates";
import { useRealtime } from "@/lib/realtime";
import { Panel } from "../ui";

const KIND: Record<PrintJobDTO["kind"], string> = {
  ORDER_AUTO: "Comanda",
  ORDER_REPRINT: "Ristampa",
  ORDER_CANCELLED: "Annullamento",
  TAB_MOVED: "Spostamento",
  ITEMS_REMOVED: "Tolto",
  DAY_CLOSE: "Chiusura",
  TEST: "Prova",
};

const STATUS: Record<
  PrintJobDTO["status"],
  { label: string; tone: "success" | "warning" | "neutral" | "info" }
> = {
  PENDING: { label: "In attesa", tone: "warning" },
  PRINTING: { label: "In stampa", tone: "info" },
  PRINTED: { label: "Stampata", tone: "success" },
  FAILED: { label: "Non stampata", tone: "warning" },
  CANCELLED: { label: "Annullata", tone: "neutral" },
};

/** Where this order's tickets were printed, and "print again". */
export function OrderPrints({ orderId, timeZone }: { orderId: string; timeZone: string }) {
  const qc = useQueryClient();
  const key = ["admin", "order", orderId, "prints"] as const;
  const { data } = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => api.admin.orders.prints(orderId, signal),
    refetchInterval: (q) =>
      q.state.data?.jobs.some((j) => j.status === "PENDING" || j.status === "PRINTING") ? 3_000 : 30_000,
  });
  useRealtime(["kitchen"], (e) => {
    if (e.type === "print.updated" && (e.orderId === orderId || e.orderId === null))
      void qc.invalidateQueries({ queryKey: key });
  });
  const reprint = useMutation({
    mutationFn: (printerId: string | null) => api.admin.orders.print(orderId, printerId),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: key });
      toast.success(r.printers === 1 ? "Ristampa inviata" : `Ristampa inviata a ${r.printers} stampanti`);
    },
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Ristampa non riuscita."),
  });

  if (!data || data.printers === 0) return null;
  return (
    <Panel
      title="Comande stampate"
      actions={
        <Button
          size="sm"
          variant="secondary"
          loading={reprint.isPending}
          onClick={() => reprint.mutate(null)}
        >
          <Printer className="size-4" /> Ristampa
        </Button>
      }
    >
      {data.jobs.length === 0 ? (
        <p className="text-body-sm text-fg-muted">
          Nessuna comanda stampata per questo ordine: si stampa da sola quando lo accetti.
        </p>
      ) : (
        <ul className="divide-y divide-line">
          {data.jobs.map((j) => (
            <li
              key={j.id}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2.5 first:pt-0 last:pb-0"
            >
              <div className="min-w-0 flex-1">
                <p className="text-body-sm font-semibold">
                  {KIND[j.kind]} <span className="font-normal text-fg-muted">su {j.printerName}</span>
                </p>
                <p className="text-caption text-fg-muted">
                  {formatOrderDate(j.printedAt ?? j.createdAt, timeZone)}
                  {j.status !== "PRINTED" && j.lastError ? ` · ${j.lastError}` : ""}
                  {j.status === "PRINTED" && j.warning ? ` · ${j.warning}` : ""}
                </p>
              </div>
              <Badge tone={STATUS[j.status].tone} size="md">
                {STATUS[j.status].label}
              </Badge>
              {j.status === "FAILED" ? (
                <Button size="sm" variant="ghost" onClick={() => reprint.mutate(j.printerId)}>
                  <RotateCw className="size-4" /> Ristampa qui
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
