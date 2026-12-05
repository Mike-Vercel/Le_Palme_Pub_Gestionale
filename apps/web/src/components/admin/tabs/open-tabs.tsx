"use client";

import { formatEuro } from "@lepalme/domain";
import type { DiningRoomDTO, OpenTabDTO, TabDetailDTO } from "@lepalme/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Armchair,
  ArrowRightLeft,
  Banknote,
  Check,
  CreditCard,
  Minus,
  Pencil,
  Plus,
  Printer,
  Receipt,
  RefreshCw,
  ScrollText,
  ShoppingBag,
  Split,
  Undo2,
  Wallet,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import { Badge, Chip } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState, Skeleton } from "@/components/ui/feedback";
import { Field, Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { QuantityStepper } from "@/components/ui/stepper";
import { toast } from "@/components/ui/toaster";
import { ApiError, api } from "@/lib/api";
import { cn } from "@/lib/cn";
import { haptics } from "@/lib/haptics";
import { useRealtime } from "@/lib/realtime";
import { AdminPage } from "../ui";
import { CHANGE_HANDOFF_KEY, euroInput, parseEuro, type DraftChange } from "../comanda/draft";
import { billItems, billSections, type BillItem } from "./bill";

const TABS_KEY = ["admin", "tabs"] as const;
const clock = new Intl.DateTimeFormat("it-IT", { hour: "2-digit", minute: "2-digit" });

const errorText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

/** Still to collect: the bill less what was paid before closing. */
const toCollect = (t: Pick<OpenTabDTO, "totalCents" | "paidCents">) =>
  Math.max(0, t.totalCents - t.paidCents);

/** Chosen = black (red means "occupato" on the staff screens). */
const PICKED = "bg-ink-900 text-white ring-ink-900 dark:bg-white dark:text-ink-900 dark:ring-white";

/**
 * "Conti aperti": every table and takeaway not paid yet, with its comande. From here the staff add
 * a comanda, change the guests, move customers (takeaway → table and back, table → table) and close
 * the bill (cash, card or both).
 */
export function OpenTabs({ initial, rooms }: { initial: OpenTabDTO[]; rooms: DiningRoomDTO[] }) {
  const qc = useQueryClient();
  const { data: tabs } = useQuery({
    queryKey: TABS_KEY,
    queryFn: ({ signal }) => api.admin.tabs.list(signal).then((r) => r.tabs),
    initialData: initial,
    staleTime: 10_000,
    refetchInterval: 30_000,
  });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useRealtime(["kitchen"], (event) => {
    if (event.type !== "tabs.updated" && !event.type.startsWith("order.")) return;
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      void qc.invalidateQueries({ queryKey: TABS_KEY });
      if (event.type === "tabs.updated") void qc.invalidateQueries({ queryKey: [...TABS_KEY, event.tabId] });
    }, 400);
  });
  const [openId, setOpenId] = useState<string | null>(null);

  const tables = tabs.filter((t) => t.kind === "TABLE");
  const takeaways = tabs.filter((t) => t.kind === "TAKEAWAY");
  const total = tabs.reduce((s, t) => s + toCollect(t), 0);

  return (
    <AdminPage
      title="Conti aperti"
      headerClassName="flex-col items-center text-center lg:flex-row lg:items-end lg:text-left"
      titleClassName="font-brand text-headline font-extrabold tracking-wide uppercase lg:text-display"
      description={
        tabs.length
          ? `${tabs.length} ${tabs.length === 1 ? "conto" : "conti"} da incassare · ${formatEuro(total)}`
          : "Tavoli e asporti ancora da pagare."
      }
      actions={
        // On phones "Nuova comanda" is already in the bottom bar.
        <Button asChild variant="dark" className="max-lg:hidden">
          <Link href="/admin/comanda">
            <Plus className="size-4" /> Nuova comanda
          </Link>
        </Button>
      }
    >
      {tabs.length === 0 ? (
        <EmptyState
          icon={Receipt}
          title="Nessun conto aperto"
          description="Quando mandi una comanda a un tavolo o da asporto, il conto compare qui fino a quando non lo chiudi."
        />
      ) : (
        <div className="space-y-8">
          {tables.length ? (
            <TabGroup title="Tavoli" icon={Armchair} tabs={tables} onOpen={setOpenId} />
          ) : null}
          {takeaways.length ? (
            <TabGroup title="Asporto" icon={ShoppingBag} tabs={takeaways} onOpen={setOpenId} />
          ) : null}
        </div>
      )}

      {openId ? (
        <TabSheet
          key={openId}
          id={openId}
          summary={tabs.find((t) => t.id === openId) ?? null}
          rooms={rooms}
          openTabs={tabs}
          onClose={() => setOpenId(null)}
        />
      ) : null}
    </AdminPage>
  );
}

function TabGroup({
  title,
  icon: Icon,
  tabs,
  onOpen,
}: {
  title: string;
  icon: typeof Armchair;
  tabs: OpenTabDTO[];
  onOpen: (id: string) => void;
}) {
  return (
    <section>
      <h2 className="mb-3 flex items-center gap-2.5 font-brand text-title font-extrabold tracking-wide uppercase">
        <Icon className="size-6" strokeWidth={2.4} /> {title}
        <span className="text-body font-bold text-fg-muted tabular-nums">{tabs.length}</span>
      </h2>
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {tabs.map((t) => (
          <li key={t.id}>
            <button
              type="button"
              onClick={() => onOpen(t.id)}
              className="flex w-full items-start gap-3 rounded-2xl bg-surface p-4 text-left ring-1 ring-line transition-colors hover:bg-surface-2"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-title-sm font-bold">{t.label}</span>
                <span className="mt-1 block text-caption text-fg-muted">
                  {t.comande} {t.comande === 1 ? "comanda" : "comande"}
                  {t.kind === "TABLE" && t.covers ? ` · ${t.covers} coperti` : ""}
                  {" · dalle "}
                  {clock.format(new Date(t.openedAt))}
                  {t.openedByName ? ` · ${t.openedByName}` : ""}
                </span>
                {t.kind === "TAKEAWAY" && t.pickupAt ? (
                  <Badge tone="warning" className="mt-2">
                    Ritiro alle {clock.format(new Date(t.pickupAt))}
                  </Badge>
                ) : null}
              </span>
              <span className="shrink-0 text-right">
                <span className="block text-title-sm font-extrabold tabular-nums">
                  {formatEuro(toCollect(t))}
                </span>
                {t.paidCents > 0 ? (
                  <span className="block text-caption text-fg-muted tabular-nums">
                    pagato {formatEuro(t.paidCents)}
                  </span>
                ) : null}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ------------------------------------------------------------------ one bill */

function TabSheet({
  id,
  summary,
  rooms,
  openTabs,
  onClose,
}: {
  id: string;
  summary: OpenTabDTO | null;
  rooms: DiningRoomDTO[];
  openTabs: OpenTabDTO[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const { data: tab, isPending } = useQuery({
    queryKey: [...TABS_KEY, id],
    queryFn: ({ signal }) => api.admin.tabs.get(id, signal),
  });
  const [panel, setPanel] = useState<
    "move" | "pay" | "rename" | "print" | "part" | "remove" | "change" | "comanda" | null
  >(null);
  const done = (next: TabDetailDTO) => {
    qc.setQueryData([...TABS_KEY, id], next);
    void qc.invalidateQueries({ queryKey: TABS_KEY, exact: true });
    setPanel(null);
  };
  const covers = useMutation({
    mutationFn: (n: number) => api.admin.tabs.covers(id, { covers: n }),
    onSuccess: (next) => {
      done(next);
      toast.success(`Coperti: ${next.covers}`);
    },
    onError: (e) => toast.error(errorText(e, "Coperti non aggiornati.")),
  });
  const [guests, setGuests] = useState<number | null>(null);
  const shownCovers = guests ?? tab?.covers ?? summary?.covers ?? 0;

  const title = tab?.label ?? summary?.label ?? "Conto";
  const closed = !!tab?.closedAt;

  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={title}
      description={
        tab
          ? `${tab.comande} ${tab.comande === 1 ? "comanda" : "comande"} · aperto alle ${clock.format(new Date(tab.openedAt))}${tab.openedByName ? ` da ${tab.openedByName}` : ""}`
          : undefined
      }
      size="lg"
      footer={
        tab && !closed && panel === null ? (
          <div className="grid grid-cols-3 gap-2 sm:flex sm:justify-end">
            <Button variant="secondary" className="px-2" onClick={() => setPanel("move")}>
              <ArrowRightLeft className="size-4" /> Sposta
            </Button>
            <Button variant="secondary" className="px-2" asChild>
              <Link href={`/admin/comanda?conto=${tab.id}`}>
                <Plus className="size-4" /> Aggiungi
              </Link>
            </Button>
            <Button variant="secondary" className="px-2" onClick={() => setPanel("print")}>
              <Printer className="size-4" /> Ristampa
            </Button>
            <Button className="col-span-3" onClick={() => setPanel("pay")}>
              <Receipt className="size-4" /> Chiudi conto · {formatEuro(toCollect(tab))}
            </Button>
          </div>
        ) : undefined
      }
    >
      <div className="space-y-5 px-5 pb-5 sm:px-6">
        {isPending || !tab ? (
          <div className="space-y-3">
            <Skeleton className="h-24 rounded-xl" />
            <Skeleton className="h-24 rounded-xl" />
          </div>
        ) : panel === "pay" ? (
          <PayPanel
            tab={tab}
            onBack={() => setPanel(null)}
            onDone={(next) => {
              done(next);
              onClose();
            }}
          />
        ) : panel === "move" ? (
          <MovePanel
            tab={tab}
            rooms={rooms}
            openTabs={openTabs}
            onBack={() => setPanel(null)}
            onDone={done}
          />
        ) : panel === "rename" ? (
          <RenamePanel tab={tab} onBack={() => setPanel(null)} onDone={done} />
        ) : panel === "print" ? (
          <PrintPanel tab={tab} onBack={() => setPanel(null)} />
        ) : panel === "comanda" ? (
          <WholeComanda tab={tab} onBack={() => setPanel(null)} />
        ) : panel === "part" || panel === "remove" || panel === "change" ? (
          <LinesPanel tab={tab} mode={panel} onBack={() => setPanel(null)} onDone={done} />
        ) : (
          <>
            {closed ? (
              <p className="rounded-xl bg-success-soft px-4 py-3 text-body-sm font-semibold text-success">
                Conto chiuso{tab.closedByName ? ` da ${tab.closedByName}` : ""}.
              </p>
            ) : null}

            {tab.kind === "TABLE" && !closed ? (
              <div className="flex items-center justify-between gap-3 rounded-xl bg-surface p-4 ring-1 ring-line">
                <div>
                  <p className="text-body-sm font-semibold">Coperti</p>
                  <p className="text-caption text-fg-muted">
                    {tab.coverChargeCents ? `${formatEuro(tab.coverChargeCents)} l'uno` : "gratis"}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <QuantityStepper
                    value={shownCovers}
                    min={0}
                    max={99}
                    label="Coperti"
                    onChange={setGuests}
                  />
                  {guests !== null && guests !== tab.covers ? (
                    <Button size="sm" loading={covers.isPending} onClick={() => covers.mutate(guests)}>
                      Salva
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : null}

            {tab.kind === "TAKEAWAY" && !closed ? (
              <div className="flex items-center justify-between gap-3 rounded-xl bg-surface p-4 ring-1 ring-line">
                <div className="min-w-0">
                  <p className="text-body-sm font-semibold">{tab.customerName ?? "Senza nome"}</p>
                  <p className="text-caption text-fg-muted">
                    {tab.pickupAt
                      ? `Ritiro alle ${clock.format(new Date(tab.pickupAt))}`
                      : "Ritiro appena pronto"}
                    {tab.customerPhone ? ` · ${tab.customerPhone}` : ""}
                  </p>
                </div>
                <Button size="sm" variant="ghost" onClick={() => setPanel("rename")}>
                  <Pencil className="size-4" /> Nome
                </Button>
              </div>
            ) : null}

            <div className="grid grid-cols-2 gap-2">
              <Button
                variant="secondary"
                size="sm"
                className={cn(closed && "col-span-2")}
                onClick={() => setPanel("comanda")}
              >
                <ScrollText className="size-4" /> Comanda
              </Button>
              {!closed ? (
                <>
                  <Button variant="secondary" size="sm" onClick={() => setPanel("part")}>
                    <Wallet className="size-4" /> Paga una parte
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => setPanel("change")}>
                    <RefreshCw className="size-4" /> Cambia
                  </Button>
                  <Button variant="secondary" size="sm" onClick={() => setPanel("remove")}>
                    <Minus className="size-4" /> Togli
                  </Button>
                </>
              ) : null}
            </div>

            <BillCard tab={tab} />

            {tab.payments.length ? (
              <section className="space-y-2">
                <h3 className="text-caption font-semibold tracking-wide text-fg-muted uppercase">
                  Pagato prima di chiudere
                </h3>
                <ul className="divide-y divide-line rounded-xl bg-surface ring-1 ring-line">
                  {tab.payments.map((p) => (
                    <PaymentRow key={p.id} tab={tab} payment={p} closed={closed} onDone={done} />
                  ))}
                </ul>
              </section>
            ) : null}

            <div className="space-y-1 border-t border-line pt-3">
              <div className="flex items-baseline justify-between">
                <span className="text-title-sm font-bold">Totale</span>
                <span className="text-title font-extrabold tabular-nums">{formatEuro(tab.totalCents)}</span>
              </div>
              {tab.paidCents > 0 ? (
                <>
                  <div className="flex items-baseline justify-between text-body-sm text-fg-muted">
                    <span>Già pagato</span>
                    <span className="tabular-nums">− {formatEuro(tab.paidCents)}</span>
                  </div>
                  {!closed ? (
                    <div className="flex items-baseline justify-between">
                      <span className="text-body font-bold">Da incassare</span>
                      <span className="text-title-sm font-extrabold tabular-nums">
                        {formatEuro(toCollect(tab))}
                      </span>
                    </div>
                  ) : null}
                </>
              ) : null}
            </div>
            {closed && (tab.paidCashCents !== null || tab.paidCardCents !== null) ? (
              <p className="text-body-sm text-fg-muted">
                Pagato: contanti {formatEuro(tab.paidCashCents ?? 0)} · carta{" "}
                {formatEuro(tab.paidCardCents ?? 0)}
              </p>
            ) : null}
          </>
        )}
      </div>
    </Dialog>
  );
}

/** Every comanda of the bill in one card: what was ordered, added up, then when it was asked. */
function BillCard({ tab }: { tab: TabDetailDTO }) {
  const items = billItems(tab.orders);
  const cover = tab.orders.filter((o) => !o.cancelled).reduce((s, o) => s + o.serviceFeeCents, 0);
  return (
    <section aria-label="Ordine" className="rounded-xl bg-surface p-4 ring-1 ring-line">
      <ul className="space-y-1 text-body-sm">
        {items.map((i) => (
          <ItemLine key={i.ids[0]} item={i} />
        ))}
        {cover ? (
          <li className="flex justify-between gap-3 text-fg-muted">
            <span>
              Coperto{tab.covers ? ` · ${tab.covers}` : ""}
              <PaidBadge paid={tab.paidCovers} of={tab.covers} />
            </span>
            <span className="tabular-nums">{formatEuro(cover)}</span>
          </li>
        ) : null}
        {items.length === 0 ? (
          <li className="text-fg-muted">Nessun prodotto: le comande sono annullate.</li>
        ) : null}
      </ul>
      <ul className="mt-3 space-y-0.5 border-t border-line pt-2 text-caption text-fg-muted">
        {tab.orders.map((o) => (
          <li key={o.id} className={cn(o.cancelled && "opacity-60")}>
            {o.sequence === 1 ? "Comanda" : `Aggiunta ${o.sequence - 1}`} #{o.number} ·{" "}
            {clock.format(new Date(o.placedAt))}
            {o.takenByName ? ` · ${o.takenByName}` : ""}
            {o.cancelled ? " · annullata" : ""}
            {o.replaced ? ` · cambio, al posto di ${o.replaced}` : ""}
            {o.notes ? <span className="block text-fg">Nota: {o.notes}</span> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** "Pagato", "2 di 4 pagati": what was paid before closing. */
function PaidBadge({ paid, of }: { paid: number; of: number }) {
  if (paid <= 0) return null;
  return (
    <Badge tone="success" className="ml-2 align-middle">
      <Check className="size-3" />
      {paid >= of ? "Pagato" : `${paid} di ${of} pagat${paid === 1 ? "o" : "i"}`}
    </Badge>
  );
}

/** One line of the bill; with `prices`, also the price of one when there are more. */
function ItemLine({ item: i, prices = false }: { item: BillItem; prices?: boolean }) {
  return (
    <li className={cn("flex justify-between gap-3", i.paidQuantity >= i.quantity && "text-fg-muted")}>
      <span className="min-w-0">
        <span className="font-semibold">
          {i.quantity}× {i.name}
        </span>
        <PaidBadge paid={i.paidQuantity} of={i.quantity} />
        {i.variant ? <span className="text-fg-muted"> · {i.variant}</span> : null}
        {i.asStarter ? <span className="text-fg-muted"> · come antipasto</span> : null}
        {i.modifiers.map((m) => (
          <span
            key={`${m.name}-${m.removed}`}
            className={cn("block text-caption", m.removed ? "text-danger" : "text-jade-600")}
          >
            {m.removed
              ? `Senza ${m.name.toLowerCase()}`
              : `+ ${m.quantity > 1 ? `${m.quantity}× ` : ""}${m.name}`}
          </span>
        ))}
        {i.notes ? <span className="block text-caption">“{i.notes}”</span> : null}
        {prices && i.quantity > 1 ? (
          <span className="block text-caption text-fg-muted tabular-nums">
            {formatEuro(i.unitPriceCents)} l&apos;uno
          </span>
        ) : null}
      </span>
      <span className="shrink-0 tabular-nums">{formatEuro(i.lineTotalCents)}</span>
    </li>
  );
}

/**
 * "Comanda": the whole bill in one, as the bancone ticket prints it: under its headings (antipasti,
 * pizze, bibite…), with the portions and the prices.
 */
function WholeComanda({ tab, onBack }: { tab: TabDetailDTO; onBack: () => void }) {
  const orders = tab.orders.filter((o) => !o.cancelled);
  const sections = billSections(billItems(orders));
  const cover = orders.reduce((s, o) => s + o.serviceFeeCents, 0);
  const portions = sections.reduce((s, x) => s + x.quantity, 0);
  return (
    <div className="space-y-4">
      <p className="text-body-sm text-fg-muted">
        Tutta la comanda · {orders.length} {orders.length === 1 ? "comanda" : "comande"} · {portions}{" "}
        {portions === 1 ? "pezzo" : "pezzi"}
        {tab.kind === "TABLE" && tab.covers ? ` · ${tab.covers} coperti` : ""}
      </p>
      {sections.map((s) => (
        <section key={s.name} aria-label={s.name} className="rounded-xl bg-surface p-4 ring-1 ring-line">
          <h3 className="mb-2 flex items-baseline justify-between gap-3 border-b border-line pb-2">
            <span className="font-brand text-body font-extrabold tracking-wide uppercase">{s.name}</span>
            <span className="text-caption font-semibold text-fg-muted tabular-nums">
              {s.quantity} {s.quantity === 1 ? "pezzo" : "pezzi"} · {formatEuro(s.totalCents)}
            </span>
          </h3>
          <ul className="space-y-1.5 text-body-sm">
            {s.items.map((i) => (
              <ItemLine key={i.ids[0]} item={i} prices />
            ))}
          </ul>
        </section>
      ))}
      <div className="space-y-1 border-t border-line pt-3">
        {cover ? (
          <div className="flex items-baseline justify-between text-body-sm text-fg-muted">
            <span>
              Coperto{tab.covers ? ` · ${tab.covers}` : ""}
              <PaidBadge paid={tab.paidCovers} of={tab.covers} />
            </span>
            <span className="tabular-nums">{formatEuro(cover)}</span>
          </div>
        ) : null}
        <div className="flex items-baseline justify-between">
          <span className="text-title-sm font-bold">Totale</span>
          <span className="text-title font-extrabold tabular-nums">{formatEuro(tab.totalCents)}</span>
        </div>
        {tab.paidCents > 0 ? (
          <div className="flex items-baseline justify-between text-body-sm text-fg-muted">
            <span>Già pagato · da incassare {formatEuro(toCollect(tab))}</span>
            <span className="tabular-nums">− {formatEuro(tab.paidCents)}</span>
          </div>
        ) : null}
      </div>
      <Button variant="ghost" onClick={onBack}>
        Indietro
      </Button>
    </div>
  );
}

/* ------------------------------------------------------------------ pay and close */

type Method = "CASH" | "CARD" | "SPLIT";

function PayPanel({
  tab,
  onBack,
  onDone,
}: {
  tab: TabDetailDTO;
  onBack: () => void;
  onDone: (next: TabDetailDTO) => void;
}) {
  const qc = useQueryClient();
  const [method, setMethod] = useState<Method>("CASH");
  const [cash, setCash] = useState("");
  const cashCents = parseEuro(cash);
  const due = toCollect(tab);
  const splitOk = cashCents !== null && cashCents > 0 && cashCents < due;
  const reopen = useMutation({
    mutationFn: () => api.admin.tabs.reopen(tab.id),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: TABS_KEY });
      toast.success(`${tab.label}: conto riaperto`);
    },
    onError: (e) => toast.error(errorText(e, "Conto non riaperto.")),
  });
  const close = useMutation({
    mutationFn: () =>
      api.admin.tabs.close(tab.id, method === "SPLIT" ? { method, cashCents: cashCents ?? 0 } : { method }),
    onSuccess: (next) => {
      haptics.success();
      toast.success(`${tab.label}: conto chiuso`, {
        description: formatEuro(due),
        duration: 10_000,
        action: { label: "Riapri", onClick: () => reopen.mutate() },
      });
      onDone(next);
    },
    onError: (e) => {
      haptics.error();
      toast.error(errorText(e, "Conto non chiuso: riprova."));
    },
  });
  const options: { value: Method; label: string; icon: typeof Banknote }[] = [
    { value: "CASH", label: "Contanti", icon: Banknote },
    { value: "CARD", label: "Carta (POS)", icon: CreditCard },
    { value: "SPLIT", label: "Diviso", icon: Split },
  ];
  return (
    <div className="space-y-5">
      <div className="rounded-2xl bg-surface p-5 text-center ring-1 ring-line">
        <p className="text-body-sm text-fg-muted">Da incassare</p>
        <p className="text-display font-extrabold tabular-nums">{formatEuro(due)}</p>
        {tab.paidCents > 0 ? (
          <p className="text-caption text-fg-muted">
            Conto {formatEuro(tab.totalCents)} · già pagato {formatEuro(tab.paidCents)}
          </p>
        ) : null}
      </div>
      <div className="grid grid-cols-3 gap-2">
        {options.map(({ value, label, icon: Icon }) => (
          <button
            key={value}
            type="button"
            aria-pressed={method === value}
            onClick={() => setMethod(value)}
            className={cn(
              "flex h-20 tap flex-col items-center justify-center gap-1.5 rounded-xl text-body-sm font-semibold ring-1 transition-colors ring-inset",
              method === value ? PICKED : "bg-surface text-fg ring-line hover:bg-surface-2",
            )}
          >
            <Icon className="size-5" /> {label}
          </button>
        ))}
      </div>
      {method === "SPLIT" ? (
        <div className="grid grid-cols-2 gap-3">
          <Field label="In contanti">
            {(field) => (
              <Input
                {...field}
                inputMode="decimal"
                value={cash}
                onChange={(e) => setCash(e.target.value)}
                placeholder={euroInput(Math.round(due / 2))}
                autoFocus
              />
            )}
          </Field>
          <div>
            <p className="mb-1.5 text-body-sm font-semibold">Con la carta</p>
            <p className="flex h-11 items-center rounded-md bg-surface-2 px-3 text-body font-semibold tabular-nums">
              {splitOk ? formatEuro(due - (cashCents ?? 0)) : "—"}
            </p>
          </div>
        </div>
      ) : null}
      <div className="flex gap-2">
        <Button variant="ghost" onClick={onBack}>
          Indietro
        </Button>
        <Button
          block
          size="lg"
          loading={close.isPending}
          disabled={method === "SPLIT" && !splitOk}
          onClick={() => close.mutate()}
        >
          Incassato, chiudi conto
        </Button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ paid before closing */

function PaymentRow({
  tab,
  payment,
  closed,
  onDone,
}: {
  tab: TabDetailDTO;
  payment: TabDetailDTO["payments"][number];
  closed: boolean;
  onDone: (next: TabDetailDTO) => void;
}) {
  const undo = useMutation({
    mutationFn: () => api.admin.tabs.unpay(tab.id, payment.id),
    onSuccess: (next) => {
      toast.success("Pagamento annullato: quelle cose sono di nuovo da pagare.");
      onDone(next);
    },
    onError: (e) => toast.error(errorText(e, "Pagamento non annullato.")),
  });
  const cents = payment.cashCents + payment.cardCents;
  return (
    <li className="flex items-start gap-3 px-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="text-body-sm font-semibold">
          {formatEuro(cents)} · {payment.cardCents > 0 ? "carta" : "contanti"}
          <span className="font-normal text-fg-muted">
            {" "}
            · {clock.format(new Date(payment.createdAt))}
            {payment.byName ? ` · ${payment.byName}` : ""}
          </span>
        </p>
        <p className="text-caption text-fg-muted">
          {payment.lines.map((l) => `${l.quantity}× ${l.name}`).join(", ")}
        </p>
      </div>
      {!closed ? (
        <Button size="sm" variant="ghost" loading={undo.isPending} onClick={() => undo.mutate()}>
          <Undo2 className="size-4" /> Annulla
        </Button>
      ) : null}
    </li>
  );
}

/** The price of the first `n` of a line (as the server counts it: the parts add up to the cent). */
const shareOf = (total: number, quantity: number, n: number) => Math.round((total * n) / quantity);

/**
 * "Paga una parte" (someone pays their drinks now), "Togli" (a mistake) and "Cambia" (a change of
 * mind: a Margherita that becomes a Diavola): pick how many of each line. Paid lines cannot be taken
 * off or changed.
 */
function LinesPanel({
  tab,
  mode,
  onBack,
  onDone,
}: {
  tab: TabDetailDTO;
  mode: "part" | "remove" | "change";
  onBack: () => void;
  onDone: (next: TabDetailDTO) => void;
}) {
  const qc = useQueryClient();
  const router = useRouter();
  const [picked, setPicked] = useState<Record<string, number>>({});
  /** "Pago io per 2": the coperti of the people they pay for. */
  const [covers, setCovers] = useState(0);
  const coverFee = tab.orders.filter((o) => !o.cancelled).reduce((s, o) => s + o.serviceFeeCents, 0);
  const withCovers = mode === "part" && tab.kind === "TABLE" && tab.covers > 0 && coverFee > 0;
  const coversLeft = withCovers ? Math.max(0, tab.covers - tab.paidCovers) : 0;
  const coversCents = covers
    ? shareOf(coverFee, tab.covers, tab.paidCovers + covers) - shareOf(coverFee, tab.covers, tab.paidCovers)
    : 0;
  const orders = tab.orders.filter((o) => !o.cancelled && o.items.length > 0);
  const items = orders.flatMap((o) => o.items);
  const free = (i: (typeof items)[number]) => i.quantity - i.paidQuantity;
  const set = (id: string, n: number) =>
    setPicked((p) => {
      const next = { ...p };
      if (n > 0) next[id] = n;
      else delete next[id];
      return next;
    });
  const lines = Object.entries(picked).map(([itemId, quantity]) => ({ itemId, quantity }));
  const count = lines.reduce((s, l) => s + l.quantity, 0);
  const cents = items.reduce((s, i) => {
    const n = picked[i.id] ?? 0;
    return n
      ? s +
          shareOf(i.lineTotalCents, i.quantity, i.paidQuantity + n) -
          shareOf(i.lineTotalCents, i.quantity, i.paidQuantity)
      : s;
  }, coversCents);
  const names = items
    .filter((i) => picked[i.id])
    .map((i) => `${picked[i.id]}× ${i.name}`)
    .join(", ");
  /** "Cambia": on to Nuova comanda for what they want instead; sent, it replaces these lines. */
  const change = () => {
    const handoff: DraftChange = {
      tabId: tab.id,
      tableId: tab.kind === "TABLE" ? tab.tableId : null,
      label: tab.label,
      lines: items
        .filter((i) => picked[i.id])
        .map((i) => ({
          itemId: i.id,
          quantity: picked[i.id]!,
          name: i.variant ? `${i.name} (${i.variant})` : i.name,
          cents:
            shareOf(i.lineTotalCents, i.quantity, i.paidQuantity + picked[i.id]!) -
            shareOf(i.lineTotalCents, i.quantity, i.paidQuantity),
        })),
    };
    window.sessionStorage.setItem(CHANGE_HANDOFF_KEY, JSON.stringify(handoff));
    router.push(`/admin/comanda?conto=${tab.id}&cambia=1`);
  };

  const pay = useMutation({
    mutationFn: (method: "CASH" | "CARD") => api.admin.tabs.pay(tab.id, { lines, covers, method }),
    onSuccess: (next, method) => {
      haptics.success();
      const payment = next.payments.at(-1);
      toast.success(`Pagato ${formatEuro(cents)} ${method === "CASH" ? "in contanti" : "con la carta"}`, {
        description: `Da incassare ancora: ${formatEuro(toCollect(next))}`,
        duration: 10_000,
        ...(payment
          ? {
              action: {
                label: "Annulla",
                onClick: () =>
                  void api.admin.tabs
                    .unpay(tab.id, payment.id)
                    .then((undone) => {
                      qc.setQueryData([...TABS_KEY, tab.id], undone);
                      void qc.invalidateQueries({ queryKey: TABS_KEY, exact: true });
                      toast.success("Pagamento annullato.");
                    })
                    .catch((e: unknown) => toast.error(errorText(e, "Pagamento non annullato."))),
              },
            }
          : {}),
      });
      onDone(next);
    },
    onError: (e) => {
      haptics.error();
      toast.error(errorText(e, "Pagamento non registrato: riprova."));
    },
  });
  const remove = useMutation({
    mutationFn: () => api.admin.tabs.remove(tab.id, { lines }),
    onSuccess: (next) => {
      haptics.success();
      toast.success(`Tolto: ${names}`, {
        description: "Se l'avevano già stampato, le postazioni ricevono il biglietto «TOLTO».",
      });
      onDone(next);
    },
    onError: (e) => {
      haptics.error();
      toast.error(errorText(e, "Non tolto: riprova."));
    },
  });

  return (
    <div className="space-y-4">
      <p className="text-body-sm text-fg-muted">
        {mode === "part"
          ? "Scegli cosa pagano adesso: il resto rimane sul conto."
          : mode === "change"
            ? "Scegli cosa cambiare. Poi scegli cosa vogliono invece: le postazioni ricevono «NON FARE PIÙ» e la nuova comanda."
            : "Scegli cosa togliere dal conto."}
      </p>
      <div className="space-y-4">
        {withCovers ? (
          <section aria-label="Coperti">
            <div className="flex items-center gap-3 rounded-xl bg-surface px-3 py-2.5 ring-1 ring-line">
              <button
                type="button"
                disabled={coversLeft === 0}
                onClick={() => setCovers(covers === coversLeft ? 0 : coversLeft)}
                className="min-w-0 flex-1 text-left disabled:cursor-not-allowed"
              >
                <span className={cn("block text-body-sm font-semibold", coversLeft === 0 && "text-fg-muted")}>
                  {tab.covers} {tab.covers === 1 ? "Coperto" : "Coperti"}
                </span>
                <span className="block text-caption text-fg-muted">
                  {formatEuro(Math.round(coverFee / tab.covers))} l&apos;uno
                  {tab.paidCovers > 0
                    ? coversLeft === 0
                      ? " · pagati"
                      : ` · ${tab.paidCovers} già ${tab.paidCovers === 1 ? "pagato" : "pagati"}`
                    : " · per quante persone paga?"}
                </span>
              </button>
              {coversLeft === 0 ? (
                <Badge tone="success">
                  <Check className="size-3" /> Pagati
                </Badge>
              ) : (
                <QuantityStepper
                  size="sm"
                  value={covers}
                  min={0}
                  max={coversLeft}
                  label="Coperti"
                  onChange={setCovers}
                />
              )}
            </div>
          </section>
        ) : null}
        {orders.map((o) => (
          <section key={o.id}>
            {orders.length > 1 ? (
              <h3 className="mb-1.5 text-caption font-semibold tracking-wide text-fg-muted uppercase">
                {o.sequence === 1 ? "Comanda" : `Aggiunta ${o.sequence - 1}`} · #{o.number}
              </h3>
            ) : null}
            <ul className="divide-y divide-line rounded-xl bg-surface ring-1 ring-line">
              {o.items.map((i) => {
                const left = free(i);
                const n = picked[i.id] ?? 0;
                return (
                  <li key={i.id} className="flex items-center gap-3 px-3 py-2.5">
                    <button
                      type="button"
                      disabled={left === 0}
                      onClick={() => set(i.id, n === left ? 0 : left)}
                      className="min-w-0 flex-1 text-left disabled:cursor-not-allowed"
                    >
                      <span className={cn("block text-body-sm font-semibold", left === 0 && "text-fg-muted")}>
                        {i.quantity}× {i.name}
                        {i.variant ? <span className="font-normal text-fg-muted"> · {i.variant}</span> : null}
                      </span>
                      <span className="block text-caption text-fg-muted">
                        {formatEuro(i.lineTotalCents)}
                        {i.paidQuantity > 0
                          ? left === 0
                            ? " · pagato"
                            : ` · ${i.paidQuantity} già ${i.paidQuantity === 1 ? "pagato" : "pagati"}`
                          : ""}
                      </span>
                    </button>
                    {left === 0 ? (
                      <Badge tone="success">
                        <Check className="size-3" /> Pagato
                      </Badge>
                    ) : (
                      <QuantityStepper
                        size="sm"
                        value={n}
                        min={0}
                        max={left}
                        label={i.name}
                        onChange={(v) => set(i.id, v)}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
      {mode === "part" ? (
        <div className="space-y-3">
          <div className="flex items-baseline justify-between">
            <span className="text-body font-semibold">Pagano adesso</span>
            <span className="text-title font-extrabold tabular-nums">{formatEuro(cents)}</span>
          </div>
          <div className="grid grid-cols-2 gap-2">
            <Button
              variant="dark"
              size="lg"
              disabled={count + covers === 0}
              loading={pay.isPending && pay.variables === "CASH"}
              onClick={() => pay.mutate("CASH")}
            >
              <Banknote className="size-4" /> Contanti
            </Button>
            <Button
              variant="dark"
              size="lg"
              disabled={count + covers === 0}
              loading={pay.isPending && pay.variables === "CARD"}
              onClick={() => pay.mutate("CARD")}
            >
              <CreditCard className="size-4" /> Carta
            </Button>
          </div>
          <Button variant="ghost" block onClick={onBack}>
            Indietro
          </Button>
        </div>
      ) : mode === "change" ? (
        <div className="flex gap-2">
          <Button variant="ghost" onClick={onBack}>
            Indietro
          </Button>
          <Button block size="lg" variant="dark" disabled={count === 0} onClick={change}>
            <RefreshCw className="size-4" />
            {count === 0 ? "Scegli cosa cambiare" : `Cambia ${count} ${count === 1 ? "cosa" : "cose"}`}
          </Button>
        </div>
      ) : (
        <div className="flex gap-2">
          <Button variant="ghost" onClick={onBack}>
            Indietro
          </Button>
          <Button
            block
            size="lg"
            variant="dark"
            disabled={count === 0}
            loading={remove.isPending}
            onClick={() => remove.mutate()}
          >
            <Minus className="size-4" />
            {count === 0 ? "Scegli cosa togliere" : `Togli ${count} ${count === 1 ? "cosa" : "cose"}`}
          </Button>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ print again */

const PRINT_STATE = {
  PRINTED: { label: "Stampata", tone: "success" },
  PENDING: { label: "In stampa", tone: "info" },
  FAILED: { label: "Non stampata", tone: "warning" },
  NONE: { label: "Non stampata", tone: "warning" },
} as const;

/** "Ristampa": which comande (those not printed are chosen already) and where. */
function PrintPanel({ tab, onBack }: { tab: TabDetailDTO; onBack: () => void }) {
  const { data } = useQuery({
    queryKey: [...TABS_KEY, tab.id, "prints"],
    queryFn: ({ signal }) => api.admin.tabs.prints(tab.id, signal),
    staleTime: 0,
  });
  const orders = tab.orders.filter((o) => !o.cancelled);
  const status = useMemo(() => new Map(data?.orders.map((o) => [o.orderId, o.status])), [data]);
  // Chosen at first: the comande that did not come out; otherwise the latest one.
  const defaults = useMemo(() => {
    if (!data) return new Set<string>();
    const missing = orders.filter((o) => {
      const s = status.get(o.id);
      return s === "FAILED" || s === "NONE";
    });
    return new Set((missing.length ? missing : orders.slice(-1)).map((o) => o.id));
  }, [data, orders, status]);
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const chosen = picked ?? defaults;
  // Always asked: the reprint comes out once, on the printer chosen (the only one, if there is one).
  const [pickedPrinter, setPrinterId] = useState("");
  const printerId = pickedPrinter || (data?.printers.length === 1 ? data.printers[0]!.id : "");
  const toggle = (id: string) => {
    const next = new Set(chosen);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setPicked(next);
  };
  // Two or more: one ticket each, or all on one ticket ("unite").
  const [together, setTogether] = useState<"apart" | "merged">("apart");
  const merge = chosen.size > 1 && together === "merged";
  const print = useMutation({
    mutationFn: () => api.admin.tabs.print(tab.id, { orderIds: [...chosen], printerId, merge }),
    onSuccess: (r) => {
      haptics.success();
      if (merge)
        toast.success("Comande unite ristampate", {
          description: `${r.comande} comande su un biglietto solo`,
        });
      else
        toast.success(r.comande === 1 ? "Ristampa inviata" : `${r.comande} comande ristampate`, {
          description: r.printers === 1 ? "1 biglietto" : `${r.printers} biglietti`,
        });
      onBack();
    },
    onError: (e) => {
      haptics.error();
      toast.error(errorText(e, "Ristampa non riuscita."));
    },
  });

  if (!data)
    return (
      <div className="space-y-3">
        <Skeleton className="h-16 rounded-xl" />
        <Skeleton className="h-16 rounded-xl" />
      </div>
    );
  return (
    <div className="space-y-4">
      <p className="text-body-sm text-fg-muted">Quali comande ristampare?</p>
      <ul className="space-y-2">
        {orders.map((o) => {
          const on = chosen.has(o.id);
          const state = PRINT_STATE[status.get(o.id) ?? "NONE"];
          return (
            <li key={o.id}>
              <button
                type="button"
                aria-pressed={on}
                onClick={() => toggle(o.id)}
                className={cn(
                  "flex w-full items-center gap-3 rounded-xl p-3 text-left ring-1 transition-colors ring-inset",
                  on
                    ? "bg-surface ring-2 ring-ink-900 dark:ring-white"
                    : "bg-surface ring-line hover:bg-surface-2",
                )}
              >
                <span
                  className={cn(
                    "grid size-6 shrink-0 place-items-center rounded-full ring-1 ring-inset",
                    on ? PICKED : "ring-line-strong",
                  )}
                >
                  {on ? <Check className="size-4" /> : null}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-body-sm font-bold">
                    {o.sequence === 1 ? "Comanda" : `Aggiunta ${o.sequence - 1}`} · #{o.number}
                  </span>
                  <span className="block truncate text-caption text-fg-muted">
                    {clock.format(new Date(o.placedAt))} ·{" "}
                    {o.items.map((i) => `${i.quantity}× ${i.name}`).join(", ")}
                  </span>
                </span>
                <Badge tone={state.tone}>{state.label}</Badge>
              </button>
            </li>
          );
        })}
      </ul>
      {data.printers.length === 0 ? (
        <p className="rounded-xl bg-warning-soft px-4 py-3 text-body-sm font-semibold text-warning">
          Nessuna stampante collegata a un computer di stampa: controlla in Stampanti.
        </p>
      ) : (
        <div className="space-y-2">
          <p className="text-body-sm font-semibold">Su quale stampante?</p>
          <Segmented
            ariaLabel="Su quale stampante ristampare"
            tone="ink"
            value={printerId}
            onChange={setPrinterId}
            options={data.printers.map((p) => ({ value: p.id, label: p.name }))}
          />
          <p className="text-caption text-fg-muted">
            Esce una volta sola, solo lì, con quello che si fa in quella postazione.
          </p>
        </div>
      )}
      {chosen.size > 1 ? (
        <div className="space-y-2">
          <p className="text-body-sm font-semibold">Come le stampo?</p>
          <Segmented
            ariaLabel="Comande separate o unite"
            tone="ink"
            value={together}
            onChange={(v) => setTogether(v as "apart" | "merged")}
            options={[
              { value: "apart", label: "Una per comanda" },
              { value: "merged", label: "Unite in una" },
            ]}
          />
          <p className="text-caption text-fg-muted">
            {merge
              ? "Un biglietto solo con tutto: i piatti uguali si sommano (es. 2× Margherita)."
              : `${chosen.size} biglietti, uno per comanda.`}
          </p>
        </div>
      ) : null}
      <div className="flex gap-2">
        <Button variant="ghost" onClick={onBack}>
          Indietro
        </Button>
        <Button
          block
          size="lg"
          variant="dark"
          disabled={chosen.size === 0 || !printerId}
          loading={print.isPending}
          onClick={() => print.mutate()}
        >
          <Printer className="size-4" />
          {chosen.size === 0
            ? "Scegli una comanda"
            : !printerId
              ? "Scegli la stampante"
              : chosen.size === 1
                ? "Ristampa la comanda"
                : merge
                  ? `Ristampa unite · ${chosen.size} comande`
                  : `Ristampa ${chosen.size} comande`}
        </Button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ customers who move */

function MovePanel({
  tab,
  rooms,
  openTabs,
  onBack,
  onDone,
}: {
  tab: TabDetailDTO;
  rooms: DiningRoomDTO[];
  openTabs: OpenTabDTO[];
  onBack: () => void;
  onDone: (next: TabDetailDTO) => void;
}) {
  const [mode, setMode] = useState<"TABLE" | "TAKEAWAY">("TABLE");
  const [roomId, setRoomId] = useState(
    rooms.find((r) => r.tables.some((t) => t.id === tab.tableId))?.id ?? rooms[0]?.id ?? null,
  );
  const [tableId, setTableId] = useState<string | null>(null);
  const [covers, setCovers] = useState(tab.kind === "TABLE" ? tab.covers : 0);
  const [name, setName] = useState(tab.customerName ?? "");
  const busy = new Map(
    openTabs.flatMap((t) => (t.kind === "TABLE" && t.tableId ? [[t.tableId, t] as const] : [])),
  );
  const room = rooms.find((r) => r.id === roomId) ?? null;
  const target = room?.tables.find((t) => t.id === tableId) ?? null;

  const move = useMutation({
    mutationFn: () =>
      api.admin.tabs.move(
        tab.id,
        mode === "TABLE" ? { mode, tableId: tableId!, covers } : { mode, customerName: name.trim() || null },
      ),
    onSuccess: (next) => {
      haptics.success();
      // Only a change of table prints "SPOSTATO"; table to takeaway and back prints nothing for now.
      const sameKind = (next.kind === "TABLE") === (tab.kind === "TABLE");
      toast.success(`Spostato: ${next.label}`, {
        description: sameKind
          ? "Le postazioni che avevano già stampato ricevono il biglietto «SPOSTATO»."
          : "Non si stampa niente: avvisa tu la cucina se serve.",
      });
      onDone(next);
    },
    onError: (e) => {
      haptics.error();
      toast.error(errorText(e, "Spostamento non riuscito."));
    },
  });

  return (
    <div className="space-y-4">
      <p className="text-body-sm text-fg-muted">
        Da <strong className="text-fg">{tab.label}</strong> {tab.kind === "TABLE" ? "a…" : "a un tavolo:"}
      </p>
      {tab.kind === "TABLE" ? (
        <Segmented
          ariaLabel="Dove vanno"
          value={mode}
          onChange={setMode}
          options={[
            {
              value: "TABLE",
              label: (
                <>
                  <Armchair className="size-4" /> Al tavolo
                </>
              ),
            },
            {
              value: "TAKEAWAY",
              label: (
                <>
                  <ShoppingBag className="size-4" /> Asporto
                </>
              ),
            },
          ]}
        />
      ) : null}
      {mode === "TABLE" ? (
        <div className="space-y-3">
          {rooms.length > 1 ? (
            <div className="-mx-1 scrollbar-none flex gap-2 overflow-x-auto px-1 pb-1">
              {rooms.map((r) => (
                <Chip key={r.id} selected={r.id === roomId} onClick={() => setRoomId(r.id)}>
                  {r.name}
                </Chip>
              ))}
            </div>
          ) : null}
          <div className="grid grid-cols-5 gap-2 sm:grid-cols-8">
            {room?.tables
              .filter((t) => t.isActive)
              .map((t) => {
                const other = busy.get(t.id);
                const here = t.id === tab.tableId;
                return (
                  <button
                    key={t.id}
                    type="button"
                    disabled={!!other || here}
                    onClick={() => setTableId(t.id)}
                    aria-pressed={t.id === tableId}
                    aria-label={`${room.name}, tavolo ${t.label}${other ? ", occupato" : ""}`}
                    className={cn(
                      "grid h-13 tap place-items-center rounded-md text-title-sm font-bold tabular-nums ring-1 transition-colors ring-inset disabled:cursor-not-allowed",
                      t.id === tableId
                        ? PICKED
                        : other || here
                          ? "bg-surface-2 text-fg-subtle line-through ring-line"
                          : "bg-canvas text-fg ring-line hover:bg-surface-2",
                    )}
                  >
                    {t.label}
                  </button>
                );
              })}
          </div>
          <p className="text-caption text-fg-muted">I tavoli barrati sono occupati.</p>
          <div className="flex items-center justify-between gap-3">
            <span className="text-body-sm font-semibold">Coperti</span>
            <QuantityStepper value={covers} min={0} max={99} label="Coperti" onChange={setCovers} />
          </div>
        </div>
      ) : (
        <Field label="Nome o cognome" optional>
          {(field) => (
            <Input
              {...field}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Es. Rossi"
              maxLength={80}
              autoComplete="off"
            />
          )}
        </Field>
      )}
      <div className="flex gap-2">
        <Button variant="ghost" onClick={onBack}>
          Indietro
        </Button>
        <Button
          block
          size="lg"
          loading={move.isPending}
          disabled={mode === "TABLE" && !target}
          onClick={() => move.mutate()}
        >
          <ArrowRightLeft className="size-4" />
          {mode === "TABLE"
            ? target
              ? `Sposta al tavolo ${target.label}`
              : "Scegli il tavolo"
            : "Trasforma in asporto"}
        </Button>
      </div>
    </div>
  );
}

function RenamePanel({
  tab,
  onBack,
  onDone,
}: {
  tab: TabDetailDTO;
  onBack: () => void;
  onDone: (next: TabDetailDTO) => void;
}) {
  const [name, setName] = useState(tab.customerName ?? "");
  const save = useMutation({
    mutationFn: () => api.admin.tabs.rename(tab.id, { customerName: name.trim() || null }),
    onSuccess: (next) => {
      toast.success("Nome aggiornato");
      onDone(next);
    },
    onError: (e) => toast.error(errorText(e, "Nome non salvato.")),
  });
  return (
    <div className="space-y-4">
      <Field label="Nome o cognome" optional hint="Vuoto = asporto senza nome.">
        {(field) => (
          <Input
            {...field}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Es. Rossi"
            maxLength={80}
            autoComplete="off"
            autoFocus
          />
        )}
      </Field>
      <div className="flex gap-2">
        <Button variant="ghost" onClick={onBack}>
          Indietro
        </Button>
        <Button block loading={save.isPending} onClick={() => save.mutate()}>
          Salva
        </Button>
      </div>
    </div>
  );
}
