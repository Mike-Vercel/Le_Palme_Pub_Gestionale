"use client";

import { formatEuro } from "@lepalme/domain";
import type { DayCloseReportDTO, DayCloseScreenDTO, DayCloseSummaryDTO } from "@lepalme/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Moon, Printer, Receipt } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState, Skeleton } from "@/components/ui/feedback";
import { Switch } from "@/components/ui/choice";
import { toast } from "@/components/ui/toaster";
import { ApiError, api } from "@/lib/api";
import { haptics } from "@/lib/haptics";
import { AdminPage, Panel, StatTile } from "../ui";

const KEY = ["admin", "day-close"] as const;
const when = new Intl.DateTimeFormat("it-IT", {
  weekday: "short",
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

/**
 * "Chiusura di giornata": at the end of the service the report of the day (comande, every product
 * sold by heading, what was sold and collected, cash and card), kept here; printed at the bancone
 * only when asked. A day nobody closes is closed by the app at 06:00, without printing.
 */
export function DayClose({ initial }: { initial: DayCloseScreenDTO }) {
  const qc = useQueryClient();
  const { data } = useQuery({
    queryKey: KEY,
    queryFn: ({ signal }) => api.admin.dayClose.screen(signal),
    initialData: initial,
    staleTime: 15_000,
    refetchInterval: 60_000,
  });
  const [confirming, setConfirming] = useState(false);
  const [viewing, setViewing] = useState<string | null>(null);
  const report = data.current;

  return (
    <AdminPage
      title="Chiusura di giornata"
      description={`Dal ${when.format(new Date(report.from))} a ora${data.last ? ` (chiusura n. ${data.last.number + 1})` : ""}`}
      actions={
        <Button size="lg" onClick={() => setConfirming(true)} disabled={report.comande === 0 && report.payments.totalCents === 0}>
          <Moon className="size-4" /> Fai la chiusura
        </Button>
      }
    >
      <div className="space-y-8">
        {report.stillOpen.count ? (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-warning-soft px-5 py-4">
            <p className="flex items-start gap-3 text-body-sm">
              <AlertTriangle className="mt-0.5 size-5 shrink-0 text-warning" />
              <span>
                <strong>
                  {report.stillOpen.count === 1 ? "1 conto ancora aperto" : `${report.stillOpen.count} conti ancora aperti`}{" "}
                  · {formatEuro(report.stillOpen.totalCents)}
                </strong>
                <span className="block text-fg-muted">{report.stillOpen.labels.join(", ")}</span>
              </span>
            </p>
            <Button asChild variant="secondary" size="sm">
              <Link href="/admin/conti">Vai ai conti</Link>
            </Button>
          </div>
        ) : null}

        {report.comande === 0 && report.payments.totalCents === 0 ? (
          <EmptyState
            icon={Receipt}
            title="Ancora nessuna comanda"
            description="Il resoconto si riempie con le comande di oggi. Se nessuno fa la chiusura, la giornata si chiude da sola alle 6:00 (senza stampare)."
          />
        ) : (
          <ReportView report={report} />
        )}

        <Panel title="Chiusure fatte" description="Le ultime 30. Tocca per rivederla o ristamparla." padded={false}>
          {data.history.length === 0 ? (
            <p className="px-5 pt-2 pb-5 text-body-sm text-fg-muted">Nessuna chiusura ancora.</p>
          ) : (
            <ul className="divide-y divide-line">
              {data.history.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => setViewing(c.id)}
                    className="flex w-full items-center gap-4 px-5 py-3.5 text-left hover:bg-surface-2"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-body-sm">
                        <span className="font-bold tabular-nums">n. {c.number}</span>
                        <span className="tabular-nums">{when.format(new Date(c.closedAt))}</span>
                        {c.automatic ? <Badge tone="warning">Automatica</Badge> : null}
                      </span>
                      <span className="mt-0.5 block truncate text-caption text-fg-muted">
                        {c.comande === 1 ? "1 comanda" : `${c.comande} comande`}
                        {!c.automatic && c.closedByName ? ` · ${c.closedByName}` : ""}
                      </span>
                    </span>
                    <span className="shrink-0 text-right">
                      <span className="block text-body-sm font-semibold tabular-nums">{formatEuro(c.paidCents)}</span>
                      <span className="block text-caption text-fg-muted">incassato</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      {confirming ? (
        <CloseDialog
          report={report}
          onClose={() => setConfirming(false)}
          onClosed={(id) => {
            setConfirming(false);
            setViewing(id);
            void qc.invalidateQueries({ queryKey: KEY });
          }}
        />
      ) : null}
      {viewing ? (
        <ClosureDialog id={viewing} summary={data.history.find((c) => c.id === viewing) ?? null} onClose={() => setViewing(null)} />
      ) : null}
    </AdminPage>
  );
}

/** The report: numbers at a glance, then every product by comanda heading. */
function ReportView({ report }: { report: DayCloseReportDTO }) {
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <StatTile
          label="Comande"
          value={report.comande}
          hint={`${report.tables === 1 ? "1 tavolo" : `${report.tables} tavoli`} · ${report.takeaways} asporto`}
        />
        <StatTile
          label="Coperti"
          value={report.covers}
          hint={report.items === 1 ? "1 prodotto" : `${report.items} prodotti`}
        />
        <StatTile
          label="Venduto"
          value={formatEuro(report.salesCents)}
          hint={report.coversCents ? `di cui coperto ${formatEuro(report.coversCents)}` : undefined}
        />
        <StatTile
          label="Incassato"
          value={formatEuro(report.payments.totalCents)}
          hint={`Contanti ${formatEuro(report.payments.cashCents)} · Carta ${formatEuro(report.payments.cardCents)}`}
          tone="success"
        />
      </div>

      {report.unrecorded?.count ? (
        <p className="rounded-xl bg-warning-soft px-4 py-3 text-body-sm">
          <strong>
            {report.unrecorded.count === 1 ? "1 conto chiuso" : `${report.unrecorded.count} conti chiusi`} senza
            pagamento registrato · {formatEuro(report.unrecorded.totalCents)}
          </strong>{" "}
          (chiusi in automatico alle 6:00): {report.unrecorded.labels.join(", ")}.
        </p>
      ) : null}
      {report.cancelled.comande ? (
        <p className="text-body-sm text-fg-muted">
          Annullate: {report.cancelled.comande} ({formatEuro(report.cancelled.totalCents)}), non contate.
        </p>
      ) : null}

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {report.sections.map((s) => (
          <section key={s.name} className="rounded-2xl bg-surface ring-1 ring-line">
            <header className="flex items-baseline justify-between gap-3 border-b border-line px-5 py-3.5">
              <h3 className="text-body font-extrabold tracking-wide">{s.name}</h3>
              <span className="text-title-sm font-extrabold tabular-nums">{s.quantity}</span>
            </header>
            <ul className="px-5 py-2">
              {s.products.map((p) => (
                <li key={p.name} className="flex items-baseline gap-3 py-1.5 text-body-sm">
                  <span className="w-9 shrink-0 font-bold tabular-nums">{p.quantity}×</span>
                  <span className="min-w-0 flex-1">{p.name}</span>
                  <span className="shrink-0 text-fg-muted tabular-nums">{formatEuro(p.totalCents)}</span>
                </li>
              ))}
            </ul>
            <footer className="flex justify-between border-t border-line px-5 py-3 text-body-sm font-semibold">
              <span>Totale</span>
              <span className="tabular-nums">{formatEuro(s.totalCents)}</span>
            </footer>
          </section>
        ))}
      </div>
    </div>
  );
}

function CloseDialog({
  report,
  onClose,
  onClosed,
}: {
  report: DayCloseReportDTO;
  onClose: () => void;
  onClosed: (id: string) => void;
}) {
  // Not printed unless asked: it stays in the list, printable later.
  const [print, setPrint] = useState(false);
  const [force, setForce] = useState(false);
  const close = useMutation({
    mutationFn: () => api.admin.dayClose.close({ force, print }),
    onSuccess: ({ close: done, printers }) => {
      haptics.success();
      toast.success(`Chiusura n. ${done.number} fatta`, {
        description: print
          ? printers
            ? "Il resoconto esce al bancone."
            : "Nessuna stampante attiva: il resoconto resta qui."
          : "Non stampata: la trovi qui sotto e puoi stamparla quando vuoi.",
      });
      onClosed(done.id);
    },
    onError: (e) => {
      haptics.error();
      if (e instanceof ApiError && e.fieldErrors?.force) setForce(true);
      toast.error(e instanceof ApiError ? e.message : "Chiusura non riuscita: riprova.");
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Chiudere la giornata?"
      description={`Dal ${when.format(new Date(report.from))} a ora`}
      size="sm"
      footer={
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onClose}>
            Annulla
          </Button>
          <Button loading={close.isPending} onClick={() => close.mutate()}>
            <Moon className="size-4" /> {force && report.stillOpen.count ? "Chiudi comunque" : "Chiudi la giornata"}
          </Button>
        </div>
      }
    >
      <div className="space-y-4 px-6 pb-4 text-body-sm">
        <dl className="space-y-1.5">
          <div className="flex justify-between">
            <dt>Comande</dt>
            <dd className="font-semibold tabular-nums">{report.comande}</dd>
          </div>
          <div className="flex justify-between">
            <dt>Venduto</dt>
            <dd className="font-semibold tabular-nums">{formatEuro(report.salesCents)}</dd>
          </div>
          <div className="flex justify-between">
            <dt>Incassato</dt>
            <dd className="font-semibold tabular-nums">{formatEuro(report.payments.totalCents)}</dd>
          </div>
        </dl>
        {report.stillOpen.count ? (
          <p className="rounded-xl bg-warning-soft px-4 py-3">
            {report.stillOpen.count === 1 ? "C'è ancora un conto aperto" : `Ci sono ancora ${report.stillOpen.count} conti aperti`}{" "}
            ({report.stillOpen.labels.join(", ")}). Se chiudi comunque, restano aperti e finiscono nella prossima
            giornata.
          </p>
        ) : null}
        <label className="flex items-center justify-between gap-3 rounded-xl bg-surface-2 px-4 py-3 font-medium">
          <span className="flex items-center gap-2">
            <Printer className="size-4" /> Stampa il resoconto al bancone
          </span>
          <Switch checked={print} onCheckedChange={setPrint} />
        </label>
      </div>
    </Dialog>
  );
}

function ClosureDialog({
  id,
  summary,
  onClose,
}: {
  id: string;
  summary: DayCloseSummaryDTO | null;
  onClose: () => void;
}) {
  const { data } = useQuery({
    queryKey: [...KEY, id],
    queryFn: ({ signal }) => api.admin.dayClose.get(id, signal),
  });
  const reprint = useMutation({
    mutationFn: () => api.admin.dayClose.print(id),
    onSuccess: () => toast.success("Resoconto inviato al bancone"),
    onError: (e) => toast.error(e instanceof ApiError ? e.message : "Stampa non riuscita."),
  });
  const head = data ?? summary;
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={head ? `Chiusura n. ${head.number}` : "Chiusura"}
      description={
        head
          ? `Dal ${when.format(new Date(head.from))} al ${when.format(new Date(head.closedAt))}${head.automatic ? " · automatica" : head.closedByName ? ` · ${head.closedByName}` : ""}`
          : undefined
      }
      size="xl"
      footer={
        <div className="flex justify-end">
          <Button variant="secondary" loading={reprint.isPending} onClick={() => reprint.mutate()}>
            <Printer className="size-4" /> Stampa
          </Button>
        </div>
      }
    >
      <div className="px-5 pb-5 sm:px-6">
        {data ? (
          <ReportView report={data.report} />
        ) : (
          <div className="space-y-3">
            <Skeleton className="h-24 rounded-xl" />
            <Skeleton className="h-48 rounded-xl" />
          </div>
        )}
      </div>
    </Dialog>
  );
}
