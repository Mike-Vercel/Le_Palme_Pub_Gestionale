"use client";

import { formatEuro } from "@lepalme/domain";
import type { DiningRoomDTO, OpenTabDTO, TabDetailDTO } from "@lepalme/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Armchair,
  ArrowRightLeft,
  Banknote,
  CreditCard,
  Pencil,
  Plus,
  Receipt,
  ShoppingBag,
  Split,
} from "lucide-react";
import Link from "next/link";
import { useRef, useState } from "react";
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
import { euroInput, parseEuro } from "../comanda/draft";

const TABS_KEY = ["admin", "tabs"] as const;
const clock = new Intl.DateTimeFormat("it-IT", { hour: "2-digit", minute: "2-digit" });

const errorText = (e: unknown, fallback: string) => (e instanceof ApiError ? e.message : fallback);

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
  const total = tabs.reduce((s, t) => s + t.totalCents, 0);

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
              <span className="shrink-0 text-title-sm font-extrabold tabular-nums">
                {formatEuro(t.totalCents)}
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
  const [panel, setPanel] = useState<"move" | "pay" | "rename" | null>(null);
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
          <div className="grid grid-cols-2 gap-2 sm:flex sm:justify-end">
            <Button variant="secondary" onClick={() => setPanel("move")}>
              <ArrowRightLeft className="size-4" /> Sposta
            </Button>
            <Button variant="secondary" asChild>
              <Link href={`/admin/comanda?conto=${tab.id}`}>
                <Plus className="size-4" /> Aggiungi
              </Link>
            </Button>
            <Button className="col-span-2" onClick={() => setPanel("pay")}>
              <Receipt className="size-4" /> Chiudi conto · {formatEuro(tab.totalCents)}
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

            <ol className="space-y-3">
              {tab.orders.map((o) => (
                <li
                  key={o.id}
                  className={cn("rounded-xl bg-surface p-4 ring-1 ring-line", o.cancelled && "opacity-60")}
                >
                  <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
                    <p className="text-body-sm font-bold">
                      {o.sequence === 1 ? "Comanda" : `Aggiunta ${o.sequence - 1}`} · #{o.number}
                      {o.cancelled ? (
                        <Badge tone="warning" className="ml-2">
                          Annullata
                        </Badge>
                      ) : null}
                    </p>
                    <p className="text-caption text-fg-muted">
                      {clock.format(new Date(o.placedAt))}
                      {o.takenByName ? ` · ${o.takenByName}` : ""}
                    </p>
                  </div>
                  <ul className={cn("space-y-1 text-body-sm", o.cancelled && "line-through")}>
                    {o.items.map((i) => (
                      <li key={i.id} className="flex justify-between gap-3">
                        <span className="min-w-0">
                          <span className="font-semibold">
                            {i.quantity}× {i.name}
                          </span>
                          {i.variant ? <span className="text-fg-muted"> · {i.variant}</span> : null}
                          {i.modifiers.map((m) => (
                            <span
                              key={`${m.name}-${m.removed}`}
                              className={cn(
                                "block text-caption",
                                m.removed ? "text-danger" : "text-jade-600",
                              )}
                            >
                              {m.removed
                                ? `Senza ${m.name.toLowerCase()}`
                                : `+ ${m.quantity > 1 ? `${m.quantity}× ` : ""}${m.name}`}
                            </span>
                          ))}
                          {i.notes ? <span className="block text-caption">“{i.notes}”</span> : null}
                        </span>
                        <span className="shrink-0 tabular-nums">{formatEuro(i.lineTotalCents)}</span>
                      </li>
                    ))}
                    {o.serviceFeeCents ? (
                      <li className="flex justify-between gap-3 text-fg-muted">
                        <span>Coperto</span>
                        <span className="tabular-nums">{formatEuro(o.serviceFeeCents)}</span>
                      </li>
                    ) : null}
                  </ul>
                  {o.notes ? <p className="mt-2 text-caption text-fg-muted">Nota: {o.notes}</p> : null}
                </li>
              ))}
            </ol>

            <div className="flex items-baseline justify-between border-t border-line pt-3">
              <span className="text-title-sm font-bold">Totale</span>
              <span className="text-title font-extrabold tabular-nums">{formatEuro(tab.totalCents)}</span>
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
  const splitOk = cashCents !== null && cashCents > 0 && cashCents < tab.totalCents;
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
        description: formatEuro(tab.totalCents),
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
        <p className="text-display font-extrabold tabular-nums">{formatEuro(tab.totalCents)}</p>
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
              method === value
                ? "bg-brand text-on-brand ring-brand"
                : "bg-surface text-fg ring-line hover:bg-surface-2",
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
                placeholder={euroInput(Math.round(tab.totalCents / 2))}
                autoFocus
              />
            )}
          </Field>
          <div>
            <p className="mb-1.5 text-body-sm font-semibold">Con la carta</p>
            <p className="flex h-11 items-center rounded-md bg-surface-2 px-3 text-body font-semibold tabular-nums">
              {splitOk ? formatEuro(tab.totalCents - (cashCents ?? 0)) : "—"}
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
                        ? "bg-brand text-on-brand ring-brand"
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
