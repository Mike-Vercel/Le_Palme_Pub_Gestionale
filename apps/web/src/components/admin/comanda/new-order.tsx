"use client";

import { FAMILY_SURCHARGE_CENTS, formatEuro } from "@lepalme/domain";
import type { OpenTabDTO, StaffMenuDTO, StaffMenuProductDTO } from "@lepalme/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Armchair,
  Copy,
  NotebookPen,
  Pencil,
  Plus,
  PlusCircle,
  Receipt,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShoppingBag,
  Trash2,
  X,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Chip } from "@/components/ui/badge";
import { Switch } from "@/components/ui/choice";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input, Textarea } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { QuantityStepper } from "@/components/ui/stepper";
import { toast } from "@/components/ui/toaster";
import { ApiError, api } from "@/lib/api";
import { cn } from "@/lib/cn";
import { haptics } from "@/lib/haptics";
import { useRealtime } from "@/lib/realtime";
import { AdminPage } from "../ui";
import {
  CHANGE_HANDOFF_KEY,
  DEFAULT_EXTRA_CENTS,
  MAX_QUANTITY,
  ownPriceOf,
  addFamily,
  addFreeLine,
  addLines,
  addProduct,
  baseCents,
  dropOne,
  duplicateLine,
  emptyDraft,
  euroInput,
  draftFrom,
  hasMeal,
  indexProducts,
  isDrinkSection,
  isPizzaSection,
  lastLineOf,
  lineKind,
  lineName,
  menuCents,
  menuFor,
  parseChange,
  parseEuro,
  pickupIso,
  productOf,
  readDraftRaw,
  shownLine,
  subscribeDraft,
  totals,
  unitCents,
  variantOf,
  withKey,
  writeDraft,
  type Draft,
  type DraftChange,
  type DraftLine,
  type ProductIndex,
  type DraftExtra,
} from "./draft";
import { FamilyDialog, FamilyRow } from "./family";
import type { QuickDraftLine, QuickOrder } from "./quick";
import { QuickBar, QuickDialog, tableOf } from "./quick-dialog";

const NOTE_SHORTCUTS = ["Ben cotta", "Poco cotta", "Tagliata", "Senza ghiaccio", "Da portare dopo"];

type SetDraft = (update: (d: Draft) => Draft) => void;

/**
 * "Nuova comanda": a waiter (or the owner) takes an order on the phone — at a table or for
 * takeaway — changes every dish as the customer asks (more, less, without, extra, notes) and sends
 * it: the pub's printers print it at once, each station with its own dishes.
 */
export function NewOrder({ initial }: { initial: StaffMenuDTO }) {
  const qc = useQueryClient();
  // Every visit renders the menu on the server, fresher than what an earlier visit left in this
  // browser (a product moved to another section from Menu in the meantime): it goes in first, and
  // one more check on arrival covers a page restored from the browser history.
  useLayoutEffect(() => {
    qc.setQueryData(["admin", "orders", "menu"], initial);
  }, [qc, initial]);
  const { data } = useQuery({
    queryKey: ["admin", "orders", "menu"],
    queryFn: ({ signal }) => api.admin.orders.menu(signal),
    initialData: initial,
    staleTime: 60_000,
    refetchOnMount: "always",
  });
  const base = data ?? initial;
  // Tables and takeaways open now: kept fresh, another waiter may have opened (or closed) one.
  const { data: openTabs } = useQuery({
    queryKey: ["admin", "tabs"],
    queryFn: ({ signal }) => api.admin.tabs.list(signal).then((r) => r.tabs),
    initialData: initial.openTabs,
    staleTime: 10_000,
    refetchInterval: 30_000,
  });
  const refresh = useRef<ReturnType<typeof setTimeout> | null>(null);
  useRealtime(["kitchen", "catalog"], (event) => {
    // A product added (from another phone too) or changed in Menu.
    if (event.type === "catalog.changed") {
      void qc.invalidateQueries({ queryKey: ["admin", "orders", "menu"] });
      return;
    }
    if (event.type !== "tabs.updated" && event.type !== "order.created") return;
    if (refresh.current) clearTimeout(refresh.current);
    refresh.current = setTimeout(() => void qc.invalidateQueries({ queryKey: ["admin", "tabs"] }), 400);
  });

  // The comanda lives in the browser until it is sent (survives a reload or a locked phone).
  const raw = useSyncExternalStore(subscribeDraft, readDraftRaw, () => null);
  const draft = draftFrom(raw, base);
  const setDraft: SetDraft = (update) => writeDraft(withKey(update(draftFrom(readDraftRaw(), base))));
  const [editing, setEditing] = useState<string | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  /** "Scrivi qui" / "Aggiungi al menu" open: what was searched, the section on screen. */
  const [writing, setWriting] = useState<{ name: string; categoryId: string | null; save: boolean } | null>(
    null,
  );
  /** The line whose "Aggiunte" are being chosen. */
  const [adding, setAdding] = useState<string | null>(null);
  /** Just added: "Ci sono aggiunte?" */
  const [asking, setAsking] = useState<{ key: string; name: string } | null>(null);
  /** "Pizza familiare" open: which pizza (or two halves) and the additions on each. */
  const [familyOpen, setFamilyOpen] = useState(false);
  /** "Scrivi la comanda": open, and what is written (what was not understood stays, to correct). */
  const [quickOpen, setQuickOpen] = useState(false);
  const [quickText, setQuickText] = useState("");

  // "Aggiungi" from Conti aperti: /admin/comanda?conto=<id> opens the comanda on that tab;
  // "Cambia" (&cambia=1) also carries the lines this comanda takes the place of.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const id = params.get("conto");
    if (!id) return;
    window.history.replaceState(null, "", window.location.pathname);
    const handoff = params.get("cambia")
      ? parseChange(window.sessionStorage.getItem(CHANGE_HANDOFF_KEY))
      : null;
    window.sessionStorage.removeItem(CHANGE_HANDOFF_KEY);
    const tab = initial.openTabs.find((t) => t.id === id);
    if (!tab) return;
    const d = draftFrom(readDraftRaw(), base);
    const change = handoff?.tabId === tab.id ? handoff : d.change;
    const room = base.rooms.find((r) => r.tables.some((t) => t.id === tab.tableId));
    writeDraft(
      withKey(
        tab.kind === "TABLE"
          ? {
              ...d,
              mode: "TABLE",
              roomId: room?.id ?? d.roomId,
              tableId: tab.tableId,
              coversTouched: false,
              change,
            }
          : { ...d, mode: "TAKEAWAY", tabId: tab.id, change },
      ),
    );
    if (handoff) window.scrollTo({ top: 0 });
    // Only on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const table = base.rooms
    .flatMap((r) => r.tables.map((t) => ({ ...t, room: r })))
    .find((t) => t.id === draft.tableId);
  const tableTab =
    draft.mode === "TABLE" && table
      ? (openTabs.find((t) => t.kind === "TABLE" && t.tableId === table.id) ?? null)
      : null;
  const takeawayTab =
    draft.mode === "TAKEAWAY" && draft.tabId ? (openTabs.find((t) => t.id === draft.tabId) ?? null) : null;
  const openTab = tableTab ?? takeawayTab;
  // Drinks cost "servito" only at a table with a pizza or a panino (on its bill or in this comanda);
  // to take away, or with drinks and antipasti only, the lower price.
  const served = draft.mode === "TABLE" && (!!tableTab?.served || hasMeal(draft, base));
  const menu = menuFor(base, served);
  const products = indexProducts(menu);
  // A table already open keeps its guests until the waiter changes them.
  const covers =
    draft.mode === "TABLE" ? (draft.coversTouched || !tableTab ? draft.covers : tableTab.covers) : 0;
  const shown = { ...draft, covers };
  const destination =
    draft.mode === "TABLE"
      ? table
        ? `${table.room.name} · Tavolo ${table.label}`
        : null
      : draft.tabId
        ? (takeawayTab?.label ?? null)
        : draft.customerName.trim()
          ? `Asporto · ${draft.customerName.trim()}`
          : "Nuovo asporto";
  const sum = totals(shown, products, menu.coverChargeCents, tableTab?.covers ?? 0);

  const send = useMutation({
    mutationFn: () => {
      const newTakeaway = draft.mode === "TAKEAWAY" && !draft.tabId;
      // At a table the name is only to remember it by (kept when the table has none yet).
      const named = newTakeaway || draft.mode === "TABLE";
      return api.admin.orders.create({
        idempotencyKey: draft.idempotencyKey,
        mode: draft.mode,
        tableId: draft.mode === "TABLE" ? draft.tableId : null,
        // A change goes to the bill it came from, in place of its lines.
        tabId: draft.change ? draft.change.tabId : draft.mode === "TAKEAWAY" ? draft.tabId : null,
        replaces: draft.change?.lines.map(({ itemId, quantity }) => ({ itemId, quantity })) ?? [],
        covers: draft.mode === "TABLE" && draft.coversTouched ? draft.covers : null,
        customerName: named && draft.customerName.trim() ? draft.customerName.trim() : null,
        customerPhone: newTakeaway && draft.customerPhone.trim() ? draft.customerPhone : null,
        pickupAt: newTakeaway ? pickupIso(draft.pickupTime) : null,
        notes: draft.notes,
        lines: draft.lines.map((l) => ({
          productId: l.productId,
          variantId: l.variantId,
          quantity: l.quantity,
          removed: l.removed,
          extras: l.extras,
          notes: l.notes,
          priceCents: l.priceCents ?? null,
          name: l.productId ? null : (l.name ?? null),
          categoryId: l.productId ? null : (l.categoryId ?? null),
          asStarter: !!l.asStarter,
          half: l.productId ? (l.half ?? null) : null,
          family: l.productId ? !!l.family : false,
        })),
      });
    },
    onSuccess: (result) => {
      haptics.success();
      const sent = draftFrom(readDraftRaw(), base);
      const addition = result.sequence > 1;
      const printers = result.printers === 1 ? "1 stampante" : `${result.printers} stampanti`;
      if (sent.change)
        toast.success(`Cambio inviato · #${result.number}`, {
          description: `${result.label} · al posto di ${changeNames(sent.change)}${
            result.printers > 0 ? ` · ${printers}` : ""
          }`,
        });
      else if (result.printers > 0)
        toast.success(
          addition ? `Aggiunta inviata · #${result.number}` : `Comanda #${result.number} inviata`,
          {
            description: `${result.label} · ${printers}`,
          },
        );
      else if (addition && result.tabKind === "TAKEAWAY")
        toast.success(`Aggiunta salvata · ${result.label}`, {
          description: "Niente da preparare (solo bevande): non si stampa.",
        });
      else
        toast.warning(`Comanda #${result.number} salvata, ma non stampata`, {
          description: "Nessuna stampante attiva per questi prodotti: controlla Stampanti.",
          duration: 10_000,
        });
      setReviewOpen(false);
      writeDraft(emptyDraft(menu, { mode: sent.mode, roomId: sent.roomId }));
      void qc.invalidateQueries({ queryKey: ["admin", "tabs"] });
    },
    onError: (e) => {
      haptics.error();
      void qc.invalidateQueries({ queryKey: ["admin", "tabs"] });
      toast.error(
        e instanceof ApiError ? e.message : "Comanda non inviata: controlla la connessione e riprova.",
      );
    },
  });

  const submit = () => {
    if (draft.lines.length === 0) return toast.error("La comanda è vuota.");
    for (const l of draft.lines) {
      const product = productOf(products, l);
      const choice = missingChoice(l, product);
      if (choice) {
        setReviewOpen(false);
        setEditing(l.key);
        return toast.error(`${product!.name}: scegli «${choice.toLowerCase()}».`);
      }
    }
    const unnamed = draft.lines.find((l) => !l.productId && !l.name?.trim());
    if (unnamed) {
      setEditing(unnamed.key);
      return toast.error("Scrivi cosa hanno ordinato nella riga scritta a mano.");
    }
    if (draft.mode === "TABLE" && !draft.tableId) {
      setReviewOpen(false);
      window.scrollTo({ top: 0, behavior: "smooth" });
      return toast.error("Scegli il tavolo.");
    }
    if (draft.mode === "TAKEAWAY" && draft.tabId && !takeawayTab) {
      setReviewOpen(false);
      window.scrollTo({ top: 0, behavior: "smooth" });
      return toast.error("Questo asporto è stato chiuso: scegli «Nuovo asporto» o un altro conto.");
    }
    send.mutate();
  };

  const add = (product: StaffMenuProductDTO) => {
    if (!product.isAvailable) return;
    const variant = product.variants.find((v) => v.isAvailable) ?? null;
    if (product.variants.length > 0 && !variant) return;
    haptics.tap();
    const { draft: next, key } = addProduct(draftFrom(readDraftRaw(), base), product, variant?.id ?? null);
    writeDraft(withKey(next));
    // Sizes, brands, fillings to choose: chosen straight away.
    if (product.variants.length > 1 || product.options.some((g) => g.minSelect > 0)) setEditing(key);
    // Otherwise it is in the comanda already; the waiter says whether something goes on top.
    else setAsking({ key, name: product.name });
  };
  /**
   * The dish just added, on a line of its own: it may have joined the same dish already in the
   * comanda, and what is asked now is about this one only (the others stay as they are).
   */
  const ownLine = (key: string): string | null => {
    const d = draftFrom(readDraftRaw(), base);
    const line = d.lines.find((l) => l.key === key);
    if (!line) return null;
    if (line.quantity === 1) return key;
    const split = duplicateLine(d, key);
    const copy = split.lines[split.lines.findIndex((l) => l.key === key) + 1]!;
    writeDraft(
      withKey({
        ...split,
        lines: split.lines.map((l) => (l.key === key ? { ...l, quantity: l.quantity - 1 } : l)),
      }),
    );
    return copy.key;
  };
  /** "Aggiunte" for the one just added. */
  const additionsForLast = (key: string) => {
    setAsking(null);
    const own = ownLine(key);
    if (own) setAdding(own);
  };
  /** "Come antipasto", "senza …" for the one just added. */
  const changeAsked = (patch: (line: DraftLine) => Partial<DraftLine>) => {
    if (!asking) return;
    const own = ownLine(asking.key);
    if (!own) return;
    if (own !== asking.key) setAsking({ ...asking, key: own });
    setDraft((d) => ({ ...d, lines: d.lines.map((l) => (l.key === own ? { ...l, ...patch(l) } : l)) }));
  };
  const askedLine = asking ? (draft.lines.find((l) => l.key === asking.key) ?? null) : null;
  const askedProduct = askedLine ? productOf(products, askedLine) : undefined;

  const editingLine = draft.lines.find((l) => l.key === editing) ?? null;
  const addWritten = (free: Parameters<typeof addFreeLine>[1]) => {
    haptics.tap();
    const { draft: next } = addFreeLine(draftFrom(readDraftRaw(), base), free);
    writeDraft(withKey(next));
    setWriting(null);
    toast(`${free.name.trim()} in comanda`, { id: "added", duration: 2200 });
  };
  /** "Aggiungi al menu": the new product is in the menu at once (no reload) and in the comanda. */
  const addSaved = (
    added: { categoryId: string; product: StaffMenuProductDTO },
    quantity: number,
    notes: string,
  ) => {
    haptics.success();
    const key = ["admin", "orders", "menu"];
    qc.setQueryData<StaffMenuDTO>(key, (m) =>
      m
        ? {
            ...m,
            categories: m.categories.map((c) =>
              c.id === added.categoryId
                ? { ...c, products: [...c.products.filter((p) => p.id !== added.product.id), added.product] }
                : c,
            ),
          }
        : m,
    );
    const fresh = qc.getQueryData<StaffMenuDTO>(key) ?? menu;
    const { draft: next, key: lineKey } = addProduct(draftFrom(readDraftRaw(), fresh), added.product, null);
    writeDraft(
      withKey({
        ...next,
        lines: next.lines.map((l) => (l.key === lineKey ? { ...l, quantity, notes } : l)),
      }),
    );
    setWriting(null);
    const section = fresh.categories.find((c) => c.id === added.categoryId)?.name ?? "";
    toast.success(`${added.product.name} aggiunto al menu`, {
      description: `${section} · ${formatEuro(added.product.priceCents)} · già in comanda`,
    });
  };
  /** "Pizza familiare" chosen: one line, the halves and their additions on it. */
  const addFamilyLine = (family: Parameters<typeof addFamily>[1] & { name: string }) => {
    haptics.success();
    writeDraft(withKey(addFamily(draftFrom(readDraftRaw(), base), family).draft));
    setFamilyOpen(false);
    const extras = family.extras.map((e) => e.name).join(", ");
    toast(`Pizza familiare · ${family.name}`, {
      id: "added",
      duration: 2600,
      description: extras ? `+ ${extras}` : "in comanda",
    });
  };
  /** Prices of the comanda once these lines are in (drinks "servito" at a table with a pizza). */
  const pricesFor = (lines: QuickDraftLine[], takeaway: boolean) =>
    indexProducts(
      menuFor(
        base,
        !takeaway &&
          draft.mode === "TABLE" &&
          (!!tableTab?.served ||
            hasMeal({ lines: [...draft.lines, ...lines.map((l) => ({ ...l, key: "" }))] }, base)),
      ),
    );
  /** "Metti in comanda": the dishes read, and the table, guests, takeaway, notes written. */
  const addQuick = (order: QuickOrder) => {
    const lines = order.lines.flatMap((l) => (l.line ? [l.line] : []));
    haptics.success();
    setDraft((d) => {
      let next = addLines(d, lines);
      if (order.takeaway)
        next = {
          ...next,
          mode: "TAKEAWAY",
          tabId: d.mode === "TAKEAWAY" ? d.tabId : null,
          customerName: order.takeaway.name || next.customerName,
          pickupTime: order.takeaway.pickupTime || next.pickupTime,
        };
      else if (order.table) {
        const t = tableOf(base.rooms, order.table, d.roomId);
        if (t) next = { ...next, mode: "TABLE", roomId: t.roomId, tableId: t.id };
      }
      if (order.covers !== null) next = { ...next, covers: Math.min(99, order.covers), coversTouched: true };
      if (order.notes.length)
        next = {
          ...next,
          notes: [next.notes.trim(), ...order.notes].filter(Boolean).join(" · ").slice(0, 500),
        };
      return next;
    });
    const left = order.lines.filter((l) => !l.line).map((l) => l.text);
    setQuickText(left.join("\n"));
    setQuickOpen(false);
    const count = lines.reduce((n, l) => n + l.quantity, 0);
    toast.success(count ? `${count} ${count === 1 ? "piatto" : "piatti"} in comanda` : "Fatto", {
      id: "added",
      description: left.length ? `${left.length} da correggere: riapri «Scrivi la comanda»` : undefined,
    });
    // On the phone straight to the summary, to send it.
    if (count && !window.matchMedia("(min-width: 1024px)").matches) setReviewOpen(true);
  };
  const addingLine = draft.lines.find((l) => l.key === adding) ?? null;
  const title = destination
    ? draft.change
      ? `Cambio · ${destination}`
      : openTab
        ? `Aggiunta · ${destination}`
        : destination
    : "Comanda";

  const panel = (
    <ComandaPanel
      draft={shown}
      setDraft={setDraft}
      products={products}
      categories={menu.categories}
      coverChargeCents={menu.coverChargeCents}
      title={title}
      openTab={openTab}
      chargedCovers={tableTab?.covers ?? 0}
      onEdit={setEditing}
      onAdditions={setAdding}
      onSend={submit}
      sending={send.isPending}
    />
  );

  return (
    <AdminPage title="Nuova comanda" className="pb-36 lg:pb-16" headerClassName="sr-only lg:not-sr-only">
      <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_420px] lg:items-start lg:gap-8">
        <div className="space-y-6">
          {draft.change ? (
            <ChangeNote change={draft.change} onCancel={() => setDraft((d) => ({ ...d, change: null }))} />
          ) : null}
          <DestinationPicker
            menu={menu}
            openTabs={openTabs}
            draft={draft}
            covers={covers}
            tableTab={tableTab}
            takeawayTab={takeawayTab}
            setDraft={setDraft}
          />
          <QuickBar pending={!!quickText.trim()} onOpen={() => setQuickOpen(true)} />
          <MenuBrowser
            menu={menu}
            draft={draft}
            onAdd={add}
            onEdit={(productId) => {
              const line = lastLineOf(draft, productId);
              if (line) setEditing(line.key);
            }}
            onRemove={(product) => {
              haptics.tap();
              setDraft((d) => dropOne(d, product.id));
              toast(`Tolta 1× ${product.name}`, { id: "added", duration: 2200 });
            }}
            onWrite={(name, categoryId, save) => setWriting({ name, categoryId, save })}
            onFamily={() => setFamilyOpen(true)}
          />
        </div>
        <aside className="hidden lg:sticky lg:top-6 lg:block">{panel}</aside>
      </div>

      {/* Phones: the comanda at the thumb, opened to review and send. */}
      <div className="fixed inset-x-0 bottom-[var(--admin-nav,0px)] z-30 border-t border-line bg-canvas/95 px-4 pt-3 pb-3 backdrop-blur-md lg:hidden [html[data-keyboard]_&]:hidden">
        <Button
          size="lg"
          block
          variant={sum.count ? "success" : "secondary"}
          onClick={() => setReviewOpen(true)}
          disabled={sum.count === 0}
          className="justify-between"
        >
          <span className="flex items-center gap-2">
            <span className="grid h-7 min-w-7 place-items-center rounded-full bg-white/20 px-1.5 text-caption font-bold tabular-nums">
              {sum.count}
            </span>
            {sum.count
              ? draft.change
                ? "Rivedi il cambio"
                : openTab
                  ? "Rivedi l'aggiunta"
                  : "Rivedi e invia"
              : "Comanda vuota"}
          </span>
          <span className="tabular-nums">{formatEuro(sum.totalCents)}</span>
        </Button>
      </div>

      <Dialog
        open={reviewOpen}
        onOpenChange={setReviewOpen}
        title={title}
        description={`${sum.count} ${sum.count === 1 ? "articolo" : "articoli"}`}
        size="md"
      >
        <div className="px-5 pb-[calc(var(--safe-bottom)+20px)] sm:px-6">{panel}</div>
      </Dialog>

      {editingLine ? (
        <LineEditor
          key={editingLine.key}
          line={editingLine}
          product={productOf(products, editingLine)}
          products={products}
          categories={menu.categories}
          setDraft={setDraft}
          onAdditions={() => {
            setEditing(null);
            setAdding(editingLine.key);
          }}
          onClose={() => setEditing(null)}
        />
      ) : null}

      {writing ? (
        <WriteDialog
          initialName={writing.name}
          initialCategoryId={writing.categoryId}
          initialSave={writing.save}
          categories={menu.categories}
          onAdd={addWritten}
          onSaved={addSaved}
          onClose={() => setWriting(null)}
        />
      ) : null}

      {asking && askedLine ? (
        <AfterAdd
          name={asking.name}
          line={askedLine}
          product={askedProduct}
          pizza={isPizza(menu.categories, askedProduct)}
          onChange={changeAsked}
          onAdditions={() => additionsForLast(asking.key)}
          onClose={() => setAsking(null)}
        />
      ) : null}

      {quickOpen ? (
        <QuickDialog
          menu={menu}
          text={quickText}
          roomId={draft.roomId}
          onText={setQuickText}
          pricesFor={pricesFor}
          onAdd={addQuick}
          onClose={() => setQuickOpen(false)}
        />
      ) : null}

      {familyOpen ? (
        <FamilyDialog
          categories={menu.categories}
          toppings={menu.pizzaExtras}
          onAdd={addFamilyLine}
          onClose={() => setFamilyOpen(false)}
        />
      ) : null}

      {addingLine ? (
        <AdditionsDialog
          key={addingLine.key}
          line={addingLine}
          product={productOf(products, addingLine)}
          products={products}
          toppings={isPizza(menu.categories, productOf(products, addingLine)) ? menu.pizzaExtras : null}
          drink={isDrink(menu.categories, addingLine)}
          setDraft={setDraft}
          onClose={() => setAdding(null)}
        />
      ) : null}
    </AdminPage>
  );
}

/* ------------------------------------------------------------------ where: table or takeaway */

const clock = new Intl.DateTimeFormat("it-IT", { hour: "2-digit", minute: "2-digit" });

function DestinationPicker({
  menu,
  openTabs,
  draft,
  covers,
  tableTab,
  takeawayTab,
  setDraft,
}: {
  menu: StaffMenuDTO;
  openTabs: OpenTabDTO[];
  draft: Draft;
  covers: number;
  tableTab: OpenTabDTO | null;
  takeawayTab: OpenTabDTO | null;
  setDraft: SetDraft;
}) {
  const room = menu.rooms.find((r) => r.id === draft.roomId) ?? menu.rooms[0] ?? null;
  const table = room?.tables.find((t) => t.id === draft.tableId) ?? null;
  const [choosing, setChoosing] = useState(false);
  const showTables = draft.mode === "TABLE" && (!draft.tableId || choosing);
  const byTable = new Map(
    openTabs.flatMap((t) => (t.kind === "TABLE" && t.tableId ? [[t.tableId, t] as const] : [])),
  );
  const openInRoom = (roomId: string) =>
    menu.rooms.find((r) => r.id === roomId)?.tables.filter((t) => byTable.has(t.id)).length ?? 0;

  return (
    <section className="space-y-4 rounded-2xl bg-surface p-4 ring-1 ring-line sm:p-5">
      <Segmented
        tone="ink"
        ariaLabel="Tipo di comanda"
        value={draft.mode}
        onChange={(mode) =>
          setDraft((d) => (mode === "TAKEAWAY" ? { ...d, mode, tabId: null } : { ...d, mode }))
        }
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

      {draft.mode === "TABLE" ? (
        menu.rooms.length === 0 ? (
          <p className="text-body-sm text-fg-muted">Nessun tavolo in uso: aggiungili da «Sale e tavoli».</p>
        ) : showTables ? (
          <div className="space-y-3">
            {menu.rooms.length > 1 ? (
              <div className="flex flex-wrap justify-center gap-2">
                {menu.rooms.map((r) => {
                  const busy = openInRoom(r.id);
                  return (
                    <Chip
                      tone="ink"
                      key={r.id}
                      selected={r.id === room?.id}
                      onClick={() => setDraft((d) => ({ ...d, roomId: r.id }))}
                    >
                      {r.name}
                      {busy ? (
                        <span className="text-caption font-bold tabular-nums opacity-80">· {busy}</span>
                      ) : null}
                    </Chip>
                  );
                })}
              </div>
            ) : null}
            <div className="grid grid-cols-5 gap-2 sm:grid-cols-8 xl:grid-cols-10">
              {room?.tables.map((t) => {
                const tab = byTable.get(t.id);
                const selected = t.id === draft.tableId;
                return (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => {
                      haptics.select();
                      setDraft((d) => ({
                        ...d,
                        roomId: room.id,
                        tableId: t.id,
                        ...(d.tableId === t.id ? {} : { covers: 0, coversTouched: false }),
                      }));
                      setChoosing(false);
                    }}
                    aria-pressed={selected}
                    aria-label={`${room.name}, tavolo ${t.label}${tab ? `, occupato: da pagare ${formatEuro(leftToPay(tab))}` : ", libero"}`}
                    className={cn(
                      "flex h-14 tap flex-col items-center justify-center rounded-md ring-1 transition-colors ring-inset",
                      selected
                        ? "bg-ink-900 text-white ring-ink-900 dark:bg-white dark:text-ink-900 dark:ring-white"
                        : tab
                          ? "bg-red-50 text-red-700 ring-2 ring-red-500 dark:bg-red-500/15 dark:text-red-200"
                          : "bg-canvas text-fg ring-line hover:bg-surface-2",
                    )}
                  >
                    <span className="text-title-sm leading-none font-bold tabular-nums">{t.label}</span>
                    {tab ? (
                      <span
                        className={cn(
                          "mt-1 text-[10px] leading-none font-semibold tabular-nums",
                          selected ? "opacity-85" : "text-red-700 dark:text-red-200",
                        )}
                      >
                        {formatEuro(leftToPay(tab))}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
            <p className="flex items-center gap-2 text-caption text-fg-muted">
              <span className="size-3 rounded-sm bg-red-50 ring-2 ring-red-500" aria-hidden />
              Occupato: la comanda si aggiunge al suo conto.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
              <button
                type="button"
                onClick={() => setChoosing(true)}
                className="flex w-full min-w-0 items-center gap-3 rounded-xl bg-canvas px-4 py-3 text-left ring-1 ring-line sm:flex-1"
              >
                <span className="grid size-11 shrink-0 place-items-center rounded-lg bg-ink-900 text-title-sm font-extrabold text-white dark:bg-white dark:text-ink-900">
                  {table?.label}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-caption text-fg-muted">{room?.name}</span>
                  <span className="block truncate text-body font-bold">Tavolo {table?.label}</span>
                </span>
                <span className="shrink-0 text-body-sm font-semibold underline underline-offset-4">
                  Cambia
                </span>
              </button>
              <div className="flex items-center justify-between gap-3 px-1 sm:justify-end sm:px-0">
                <div className="sm:text-right">
                  <p className="text-body-sm font-semibold">Coperti</p>
                  <p className="text-caption text-fg-muted">
                    {menu.coverChargeCents ? `${formatEuro(menu.coverChargeCents)} l'uno` : "gratis"}
                  </p>
                </div>
                <QuantityStepper
                  value={covers}
                  min={0}
                  max={MAX_QUANTITY}
                  label="Coperti"
                  onChange={(n) => setDraft((d) => ({ ...d, covers: Math.max(0, n), coversTouched: true }))}
                />
              </div>
            </div>
            {tableTab && tableTab.customerName ? null : (
              <Field label="Nome" optional hint="Solo per ricordarti il tavolo (es. Rossi).">
                {(field) => (
                  <Input
                    {...field}
                    value={draft.customerName}
                    onChange={(e) => setDraft((d) => ({ ...d, customerName: e.target.value }))}
                    placeholder="Es. Rossi"
                    autoComplete="off"
                    maxLength={80}
                  />
                )}
              </Field>
            )}
            {tableTab ? <OpenTabNote tab={tableTab} /> : null}
          </div>
        )
      ) : (
        <div className="space-y-3">
          {draft.tabId ? (
            takeawayTab ? (
              <OpenTabNote tab={takeawayTab} />
            ) : (
              <div className="flex items-center justify-between gap-3 rounded-xl bg-warning-soft px-4 py-3 text-body-sm">
                <span>Questo asporto è stato chiuso.</span>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setDraft((d) => ({ ...d, tabId: null }))}
                >
                  Nuovo asporto
                </Button>
              </div>
            )
          ) : (
            <p className="text-body-sm text-fg-muted">
              Prima metti le pizze: nome, ora del ritiro e telefono li scrivi dopo, prima di inviare.
            </p>
          )}
        </div>
      )}
    </section>
  );
}

const changeNames = (change: DraftChange) => change.lines.map((l) => `${l.quantity}× ${l.name}`).join(", ");

/**
 * "Cambia" from Conti aperti: what this comanda takes the place of. On the page, with the way out;
 * in the comanda (whose title says it already), the lines only.
 */
function ChangeNote({ change, onCancel }: { change: DraftChange; onCancel?: () => void }) {
  return (
    <div className="flex items-start gap-3 rounded-xl bg-warning-soft px-4 py-3 text-body-sm">
      <RefreshCw className="mt-0.5 size-5 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1 space-y-1">
        {onCancel ? <p className="font-bold">Cambio · {change.label}</p> : null}
        <p className={cn(!onCancel && "font-semibold")}>Al posto di: {changeNames(change)}</p>
        {onCancel ? (
          <>
            <p className="text-fg-muted">
              Scegli cosa vogliono invece e invia: chi l&apos;aveva già stampato legge «NON FARE PIÙ».
            </p>
            <Button size="sm" variant="secondary" className="mt-2" onClick={onCancel}>
              Annulla cambio
            </Button>
          </>
        ) : null}
      </div>
    </div>
  );
}

/** What the table still has to pay: some may have paid their part already. */
const leftToPay = (tab: OpenTabDTO) => Math.max(0, tab.totalCents - tab.paidCents);

/** "Conto aperto": what is already on the tab this comanda is added to. */
function OpenTabNote({ tab }: { tab: OpenTabDTO }) {
  return (
    <div className="flex items-start gap-3 rounded-xl bg-red-50 px-4 py-3 ring-1 ring-red-500/40 dark:bg-red-500/10">
      <Receipt className="mt-0.5 size-5 shrink-0 text-red-700 dark:text-red-200" aria-hidden />
      <div className="min-w-0 flex-1 text-body-sm">
        <p className="font-bold">
          Conto aperto · {tab.comande} {tab.comande === 1 ? "comanda" : "comande"} ·{" "}
          {tab.paidCents > 0
            ? `da pagare ${formatEuro(leftToPay(tab))} (già pagato ${formatEuro(tab.paidCents)})`
            : formatEuro(tab.totalCents)}
        </p>
        <p className="text-fg-muted">
          {tab.kind === "TABLE"
            ? "Questa comanda si aggiunge al conto del tavolo e si stampa."
            : "Si aggiunge all'asporto. Si stampa solo se c'è qualcosa da preparare (pizze, panini…), non per le sole bevande."}
          {tab.openedByName
            ? ` Aperto da ${tab.openedByName} alle ${clock.format(new Date(tab.openedAt))}.`
            : ""}
        </p>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ the menu */

function MenuBrowser({
  menu,
  draft,
  onAdd,
  onEdit,
  onRemove,
  onWrite,
  onFamily,
}: {
  menu: StaffMenuDTO;
  draft: Draft;
  onAdd: (p: StaffMenuProductDTO) => void;
  /** A dish already in the comanda, swiped on its menu row: change the latest one, or take one off. */
  onEdit: (productId: string) => void;
  onRemove: (p: StaffMenuProductDTO) => void;
  /**
   * Something not on the menu (what was searched, the section on screen): written by hand for this
   * comanda, or added to the menu (`save`).
   */
  onWrite: (name: string, categoryId: string | null, save: boolean) => void;
  /** "Pizza familiare", at the top of the pizzas. */
  onFamily: () => void;
}) {
  const sections = useMemo(() => menu.categories.filter((c) => c.products.length > 0), [menu.categories]);
  /** The first section of pizzas opens with "Pizza familiare". */
  const familyIn = sections.find(isPizzaSection)?.id ?? null;
  const [categoryId, setCategoryId] = useState(sections[0]?.id ?? "");
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const found = q
    ? sections.flatMap((c) =>
        c.products.filter(
          (p) => p.name.toLowerCase().includes(q) || p.ingredients.some((i) => i.toLowerCase().includes(q)),
        ),
      )
    : [];
  const familyFound = !!familyIn && !!q && ("pizza familiare".includes(q) || q.includes("famil"));
  // A familiare counts on its own row, not on the pizzas it is made of.
  const inComanda = new Map<string, number>();
  let families = 0;
  for (const l of draft.lines)
    if (l.family) families += l.quantity;
    else if (l.productId) inComanda.set(l.productId, (inComanda.get(l.productId) ?? 0) + l.quantity);
  const familyRow = <FamilyRow key="pizza-familiare" count={families} onClick={onFamily} />;
  const write = (save: boolean) => {
    onWrite(query.trim(), query.trim() ? null : categoryId || null, save);
    setQuery("");
  };

  // One long menu: the sticky bar follows the section on screen, a tap on it scrolls there.
  const bar = useRef<HTMLElement>(null);
  const sectionEls = useRef(new Map<string, HTMLElement>());
  /** While a tap scrolls the page, the bar does not follow the sections it passes. */
  const jumping = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Where the sticky bar ends on screen once stuck: the sections scroll in below it. */
  const stuckBottom = () => {
    const el = bar.current;
    if (!el) return 0;
    return (parseFloat(getComputedStyle(el).top) || 0) + el.offsetHeight;
  };

  useEffect(() => {
    if (q) return;
    let frame = 0;
    const follow = () => {
      frame = 0;
      if (jumping.current) return;
      const line = stuckBottom() + 12;
      let current = sections[0]?.id ?? "";
      for (const s of sections) {
        const el = sectionEls.current.get(s.id);
        if (el && el.getBoundingClientRect().top <= line) current = s.id;
      }
      // At the very bottom a short last section never reaches the line: it is the one on screen.
      const end = document.documentElement.scrollHeight - window.innerHeight - 4;
      if (window.scrollY > 0 && window.scrollY >= end) current = sections.at(-1)?.id ?? current;
      setCategoryId((prev) => (prev === current ? prev : current));
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(follow);
    };
    follow();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [q, sections]);

  // The chip of the section on screen stays visible in the bar.
  useEffect(() => {
    const el = bar.current;
    const chip = el?.querySelector<HTMLElement>(`[data-category="${categoryId}"]`);
    if (!el || !chip || el.scrollWidth <= el.clientWidth) return;
    el.scrollTo({ left: chip.offsetLeft - (el.clientWidth - chip.offsetWidth) / 2, behavior: "smooth" });
  }, [categoryId]);

  useEffect(
    () => () => {
      if (jumping.current) clearTimeout(jumping.current);
    },
    [],
  );

  const jumpTo = (id: string) => {
    const el = sectionEls.current.get(id);
    if (!el) return;
    setCategoryId(id);
    if (jumping.current) clearTimeout(jumping.current);
    jumping.current = setTimeout(() => (jumping.current = null), 900);
    const top = el.getBoundingClientRect().top + window.scrollY - stuckBottom() - 8;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: Math.max(0, top), behavior: reduce ? "auto" : "smooth" });
  };

  const row = (p: StaffMenuProductDTO) => {
    const count = inComanda.get(p.id) ?? 0;
    const item = <ProductRow product={p} count={count} onAdd={onAdd} />;
    if (!count) return <li key={p.id}>{item}</li>;
    // In the comanda already: swiped left (or held) it offers "Modifica" and "Elimina".
    return (
      <Swipe
        key={p.id}
        actions={[
          {
            label: "Modifica",
            icon: <Pencil className="size-5" />,
            className: "bg-ink-900 text-white dark:bg-white dark:text-ink-900",
            onClick: () => onEdit(p.id),
          },
          {
            label: "Elimina",
            icon: <Trash2 className="size-5" />,
            className: "bg-danger text-white",
            onClick: () => onRemove(p),
          },
        ]}
        surface="bg-surface"
      >
        {item}
      </Swipe>
    );
  };

  return (
    // While typing the menu gives way to the results: the page must not shift to follow what went
    // away (scroll anchoring), the search stays where it is.
    <section className="space-y-3 [overflow-anchor:none]">
      <div data-keyboard-top className="flex scroll-mt-[calc(var(--admin-top,0px)+8px)] gap-2">
        <div className="relative min-w-0 flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-4 size-4.5 -translate-y-1/2 text-fg-subtle" />
          <Input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Cerca nel menu…"
            className="pl-11"
            aria-label="Cerca nel menu"
          />
        </div>
        <Button variant="secondary" onClick={() => write(false)} className="shrink-0">
          <NotebookPen className="size-4.5" /> Scrivi qui
        </Button>
      </div>

      {q ? (
        // As tall as the screen: the search can stay at the top, above the keyboard.
        <div className="min-h-dvh">
          <ul className="divide-y divide-line overflow-hidden rounded-2xl bg-surface ring-1 ring-line">
            {familyFound ? familyRow : null}
            {found.length === 0 && !familyFound ? (
              <li className="space-y-3 px-4 py-8 text-center text-body-sm text-fg-muted">
                <p>Nessun prodotto trovato.</p>
                <div className="flex flex-col items-center gap-2">
                  <Button variant="dark" onClick={() => write(true)}>
                    <PlusCircle className="size-4.5" /> Aggiungi «{query.trim()}» al menu
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => write(false)}>
                    <NotebookPen className="size-4" /> Scrivilo solo in questa comanda
                  </Button>
                </div>
              </li>
            ) : (
              found.map(row)
            )}
          </ul>
        </div>
      ) : (
        <>
          <nav
            ref={bar}
            className="sticky top-[var(--admin-top,0px)] z-20 -mx-4 scrollbar-none flex gap-2 overflow-x-auto border-b border-line bg-canvas/95 px-4 py-2 backdrop-blur-md lg:mx-0 lg:rounded-b-2xl lg:px-1"
            aria-label="Sezioni del menu"
          >
            {sections.map((c) => (
              <Chip
                tone="ink"
                key={c.id}
                data-category={c.id}
                selected={c.id === categoryId}
                onClick={() => jumpTo(c.id)}
                className="shrink-0"
              >
                {c.name}
              </Chip>
            ))}
          </nav>
          <div className="space-y-5">
            {sections.map((c) => (
              <section
                key={c.id}
                aria-label={c.name}
                ref={(el) => {
                  if (el) sectionEls.current.set(c.id, el);
                  else sectionEls.current.delete(c.id);
                }}
              >
                <h3 className="px-1 pb-2 text-caption font-bold tracking-[0.12em] text-fg-muted uppercase">
                  {c.name}
                </h3>
                <ul className="divide-y divide-line overflow-hidden rounded-2xl bg-surface ring-1 ring-line">
                  {c.id === familyIn ? familyRow : null}
                  {c.products.map(row)}
                </ul>
              </section>
            ))}
          </div>
        </>
      )}
    </section>
  );
}

function ProductRow({
  product: p,
  count,
  onAdd,
}: {
  product: StaffMenuProductDTO;
  count: number;
  onAdd: (p: StaffMenuProductDTO) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onAdd(p)}
      disabled={!p.isAvailable}
      className="flex w-full tap items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-2 disabled:opacity-50"
    >
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="truncate text-body font-semibold">{p.name}</span>
          {!p.isAvailable ? (
            <span className="shrink-0 rounded-full bg-surface-3 px-2 py-0.5 text-caption font-semibold text-fg-muted">
              Esaurito
            </span>
          ) : null}
        </span>
        {p.ingredients.length || p.variants.length ? (
          <span className="mt-0.5 line-clamp-2 text-caption text-fg-muted">
            {p.variants.length ? p.variants.map((v) => v.name).join(" · ") : p.ingredients.join(", ")}
          </span>
        ) : null}
      </span>
      <span className="shrink-0 text-body-sm font-semibold tabular-nums">
        {p.variants.length ? "da " : ""}
        {formatEuro(p.variants.length ? Math.min(...p.variants.map((v) => v.priceCents)) : p.priceCents)}
      </span>
      <span
        className={cn(
          "grid size-9 shrink-0 place-items-center rounded-full text-body-sm font-bold tabular-nums",
          count ? "bg-ink-900 text-white dark:bg-white dark:text-ink-900" : "bg-surface-3 text-fg",
        )}
        aria-label={count ? `${count} in comanda` : "Aggiungi"}
      >
        {count || <Plus className="size-4.5" />}
      </span>
    </button>
  );
}

/* ------------------------------------------------------------------ the comanda */

function ComandaPanel({
  draft,
  setDraft,
  products,
  categories,
  coverChargeCents,
  title,
  openTab,
  chargedCovers,
  onEdit,
  onAdditions,
  onSend,
  sending,
}: {
  draft: Draft;
  setDraft: SetDraft;
  products: ProductIndex;
  categories: MenuCategory[];
  coverChargeCents: number;
  title: string;
  /** The open table/takeaway this comanda is added to. */
  openTab: OpenTabDTO | null;
  /** Guests already charged on that table. */
  chargedCovers: number;
  onEdit: (key: string) => void;
  onAdditions: (key: string) => void;
  onSend: () => void;
  sending: boolean;
}) {
  const sum = totals(draft, products, coverChargeCents, chargedCovers);
  const coverDelta = draft.covers - chargedCovers;
  /** What the lines being changed cost: they leave the bill. */
  const replacedCents = draft.change?.lines.reduce((s, l) => s + l.cents, 0) ?? 0;
  const setQuantity = (key: string, quantity: number) =>
    setDraft((d) => ({
      ...d,
      lines:
        quantity <= 0
          ? d.lines.filter((l) => l.key !== key)
          : d.lines.map((l) => (l.key === key ? { ...l, quantity: Math.min(MAX_QUANTITY, quantity) } : l)),
    }));

  return (
    <div className="space-y-4 lg:rounded-2xl lg:bg-surface lg:p-5 lg:ring-1 lg:ring-line">
      <div className="hidden items-baseline justify-between gap-3 lg:flex">
        <h2 className="text-title font-bold">{title}</h2>
        <span className="text-caption text-fg-muted">
          {sum.count} {sum.count === 1 ? "articolo" : "articoli"}
        </span>
      </div>
      {draft.change ? <ChangeNote change={draft.change} /> : null}

      {draft.lines.length === 0 ? (
        <p className="ring-dashed rounded-xl bg-canvas px-4 py-8 text-center text-body-sm text-fg-muted ring-1 ring-line">
          Tocca un prodotto del menu per aggiungerlo.
        </p>
      ) : (
        <>
          <p className="text-caption text-fg-muted">
            Scorri una riga verso sinistra (o tienila premuta): Aggiunte, oppure Modifica per prezzo e note.
          </p>
          <ul className="space-y-2">
            {draft.lines.map((line) => {
              const product = productOf(products, line);
              if (line.productId && !product) return null;
              const variant = product ? variantOf(product, line.variantId) : null;
              const unit = unitCents(line, product, products);
              const listed = menuCents(line, product, products);
              const kind = lineKind(line);
              const corrected = product && line.priceCents != null && line.priceCents !== listed;
              const category = line.productId ? null : categoryOfLine(categories, line);
              // "Cuddiruni rosso", as the ticket prints it.
              const named = shownLine(line, product, products);
              return (
                <SwipeToEdit
                  key={line.key}
                  onEdit={() => onEdit(line.key)}
                  onAdditions={() => onAdditions(line.key)}
                >
                  <button
                    type="button"
                    onClick={() => onEdit(line.key)}
                    className="flex w-full items-start gap-3 text-left"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block text-body font-bold">
                        {line.quantity}× {named.name || "Senza nome"}
                        {named.extras.length ? (
                          <span className="font-semibold text-jade-600">
                            {" "}
                            ({named.extras.map((e) => extraLabel(e, product)).join(", ")})
                          </span>
                        ) : null}
                      </span>
                      {!line.productId ? (
                        <span className="block text-caption text-fg-muted">
                          Scritto a mano · {category ? category.name : "Altro"}
                        </span>
                      ) : null}
                      {variant ? (
                        <span className="block text-caption text-fg-muted">{variant.name}</span>
                      ) : null}
                      {kind ? <span className="block text-caption font-semibold text-fg">{kind}</span> : null}
                      {corrected ? (
                        <span className="block text-caption font-semibold text-saffron-700">
                          Prezzo corretto: {formatEuro(line.priceCents!)} (menu {formatEuro(listed!)})
                        </span>
                      ) : null}
                      {line.removed.map((r) => (
                        <span key={r} className="block text-caption font-semibold text-danger">
                          {r.toLowerCase() === "pomodoro"
                            ? "Bianca (senza pomodoro)"
                            : `Senza ${r.toLowerCase()}`}
                        </span>
                      ))}
                      {line.extras.some((e) => e.priceCents) ? (
                        <span className="block text-caption text-fg-muted">
                          Aggiunte +
                          {formatEuro(line.extras.reduce((t, e) => t + e.priceCents * e.quantity, 0))} a pezzo
                        </span>
                      ) : null}
                      {line.notes.trim() ? (
                        <span className="block text-caption font-semibold text-fg">
                          “{line.notes.trim()}”
                        </span>
                      ) : null}
                    </span>
                    <span className="shrink-0 text-body-sm font-semibold tabular-nums">
                      {formatEuro(unit * line.quantity)}
                    </span>
                  </button>
                  <div className="mt-2.5 flex items-center gap-2">
                    <QuantityStepper
                      size="sm"
                      removable
                      min={0}
                      max={MAX_QUANTITY}
                      value={line.quantity}
                      onChange={(q) => setQuantity(line.key, q)}
                    />
                    <Button size="sm" variant="ghost" className="ml-auto" onClick={() => onEdit(line.key)}>
                      <Pencil className="size-4" /> Modifica
                    </Button>
                  </div>
                </SwipeToEdit>
              );
            })}
          </ul>
        </>
      )}

      {draft.mode === "TAKEAWAY" && !draft.tabId ? <PickupFields draft={draft} setDraft={setDraft} /> : null}

      <Field label="Nota alla comanda" optional>
        {(field) => (
          <Textarea
            {...field}
            value={draft.notes}
            onChange={(e) => setDraft((d) => ({ ...d, notes: e.target.value }))}
            placeholder="Es. prima le bevande, pizze tutte insieme"
            maxLength={500}
            className="min-h-20"
          />
        )}
      </Field>

      <div className="space-y-1.5 border-t border-line pt-3 text-body-sm">
        {sum.coversCents ? (
          <>
            <div className="flex justify-between text-fg-muted">
              <span>Prodotti</span>
              <span className="tabular-nums">{formatEuro(sum.itemsCents)}</span>
            </div>
            <div className="flex justify-between text-fg-muted">
              <span>
                {chargedCovers
                  ? `Coperti ${chargedCovers} → ${draft.covers} (${coverDelta > 0 ? "+" : ""}${coverDelta} × ${formatEuro(coverChargeCents)})`
                  : `Coperto (${draft.covers} × ${formatEuro(coverChargeCents)})`}
              </span>
              <span className="tabular-nums">{formatEuro(sum.coversCents)}</span>
            </div>
          </>
        ) : null}
        <div className="flex justify-between text-title-sm font-extrabold">
          <span>{openTab ? "Questa aggiunta" : "Totale"}</span>
          <span className="tabular-nums">{formatEuro(sum.totalCents)}</span>
        </div>
        {openTab && draft.change ? (
          <div className="flex justify-between text-fg-muted">
            <span>Conto dopo il cambio</span>
            <span className="font-semibold text-fg tabular-nums">
              {formatEuro(Math.max(0, openTab.totalCents - replacedCents + sum.totalCents))}
            </span>
          </div>
        ) : openTab ? (
          <div className="flex justify-between text-fg-muted">
            <span>Conto dopo l&apos;invio ({openTab.comande + 1} comande)</span>
            <span className="font-semibold text-fg tabular-nums">
              {formatEuro(openTab.totalCents + sum.totalCents)}
            </span>
          </div>
        ) : null}
      </div>

      <Button
        size="xl"
        variant="success"
        block
        onClick={onSend}
        loading={sending}
        disabled={draft.lines.length === 0}
      >
        <Send className="size-5" />{" "}
        {draft.change ? "Invia il cambio" : openTab ? "Invia aggiunta" : "Invia comanda"}
      </Button>
      {draft.lines.length ? (
        <button
          type="button"
          onClick={() => {
            if (window.confirm("Svuotare la comanda?")) setDraft((d) => ({ ...d, lines: [], notes: "" }));
          }}
          className="mx-auto block text-caption font-semibold text-fg-muted hover:text-danger"
        >
          Svuota comanda
        </button>
      ) : null}
    </div>
  );
}

type MenuCategory = StaffMenuDTO["categories"][number];

/** A pizza (its section prints as PIZZE): familiare, half and half, "come antipasto". */
/** A drink: the lemon or the ice added to it costs nothing, unless a price is written. */
function isDrink(categories: MenuCategory[], line: DraftLine): boolean {
  return categories.some(
    (c) =>
      isDrinkSection(c) &&
      (line.productId ? c.products.some((p) => p.id === line.productId) : c.id === line.categoryId),
  );
}

function isPizza(categories: MenuCategory[], product: StaffMenuProductDTO | undefined): boolean {
  return (
    !!product &&
    product.variants.length === 0 &&
    categories.some((c) => isPizzaSection(c) && c.products.some((p) => p.id === product.id))
  );
}

/** "Pomodoro" ↔ "Senza pomodoro": an ingredient left out, on or off. */
function RemoveChip({
  ingredient,
  off,
  onToggle,
}: {
  ingredient: string;
  off: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={off}
      onClick={onToggle}
      className={cn(
        "inline-flex h-9 tap items-center gap-1.5 rounded-full px-3.5 text-body-sm font-semibold ring-1 transition-colors",
        off ? "bg-danger-soft text-danger ring-danger/40" : "bg-surface text-fg ring-line hover:bg-surface-2",
      )}
    >
      {off ? <X className="size-3.5" /> : null}
      {off ? `Senza ${ingredient.toLowerCase()}` : ingredient}
    </button>
  );
}

/**
 * Just added to the comanda, one question about the dish: a pizza "è come antipasto?", what to
 * leave out ("Biancaneve senza mozzarella"), and "Aggiunte" (their own list). "No" when nothing
 * changes, on the left as always.
 */
function AfterAdd({
  name,
  line,
  product,
  pizza,
  onChange,
  onAdditions,
  onClose,
}: {
  name: string;
  line: DraftLine;
  product: StaffMenuProductDTO | undefined;
  pizza: boolean;
  onChange: (patch: (line: DraftLine) => Partial<DraftLine>) => void;
  onAdditions: () => void;
  onClose: () => void;
}) {
  const ingredients = product?.ingredients ?? [];
  const changed = !!line.asStarter || line.removed.length > 0;
  const toggle = (ingredient: string) =>
    onChange((l) => ({
      removed: l.removed.includes(ingredient)
        ? l.removed.filter((r) => r !== ingredient)
        : [...l.removed, ingredient],
    }));
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={pizza || ingredients.length ? "Aggiunte o da togliere?" : "Ci sono aggiunte?"}
      description={`${name} è in comanda`}
      size="sm"
    >
      <div className="space-y-5 px-5 pb-[calc(var(--safe-bottom)+20px)] sm:px-6 sm:pb-6">
        {pizza ? (
          <div>
            <p className="mb-2 text-body-sm font-semibold">È come antipasto?</p>
            <div className="flex flex-wrap gap-2">
              <Chip
                tone="ink"
                selected={!line.asStarter}
                onClick={() => onChange(() => ({ asStarter: false }))}
              >
                No, con le pizze
              </Chip>
              <Chip
                tone="ink"
                selected={!!line.asStarter}
                onClick={() => {
                  haptics.select();
                  onChange(() => ({ asStarter: true }));
                }}
              >
                Sì, come antipasto
              </Chip>
            </div>
          </div>
        ) : null}
        {ingredients.length ? (
          <div>
            <p className="mb-2 text-body-sm font-semibold">
              Togli <span className="font-normal text-fg-muted">· tocca per «senza»</span>
            </p>
            <div className="flex flex-wrap gap-2">
              {ingredients.map((ingredient) => (
                <RemoveChip
                  key={ingredient}
                  ingredient={ingredient}
                  off={line.removed.includes(ingredient)}
                  onToggle={() => toggle(ingredient)}
                />
              ))}
            </div>
          </div>
        ) : null}
        <div className="grid grid-cols-2 gap-3">
          <Button size="xl" variant="secondary" onClick={onClose} autoFocus>
            {changed ? "Fatto" : "No"}
          </Button>
          <Button size="xl" variant="dark" onClick={onAdditions}>
            <PlusCircle className="size-5" /> Aggiunte
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

/** A new takeaway, once its pizzas are in: who collects it, when, and their number. */
function PickupFields({ draft, setDraft }: { draft: Draft; setDraft: SetDraft }) {
  return (
    // Black, white writing: it stands apart from the lines above (the owner's choice).
    <section
      aria-label="Chi ritira"
      data-theme="dark"
      className="space-y-3 rounded-xl bg-ink-900 p-4 text-white"
    >
      <h3 className="text-body font-bold">Chi ritira</h3>
      <Field label="Nome e cognome" optional>
        {(field) => (
          <Input
            {...field}
            value={draft.customerName}
            onChange={(e) => setDraft((d) => ({ ...d, customerName: e.target.value }))}
            placeholder="Es. Mario Rossi"
            autoComplete="off"
            autoCapitalize="words"
            enterKeyHint="next"
            maxLength={80}
          />
        )}
      </Field>
      {/* One under the other on phones: the time field is wide there and would run into the phone. */}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Ritiro alle" hint="Vuoto = appena pronto">
          {(field) => (
            <Input
              {...field}
              type="time"
              value={draft.pickupTime}
              onChange={(e) => setDraft((d) => ({ ...d, pickupTime: e.target.value }))}
            />
          )}
        </Field>
        <Field label="Telefono" optional>
          {(field) => (
            <Input
              {...field}
              type="tel"
              inputMode="tel"
              value={draft.customerPhone}
              onChange={(e) => setDraft((d) => ({ ...d, customerPhone: e.target.value }))}
              placeholder="333 123 4567"
              autoComplete="off"
              enterKeyHint="done"
            />
          )}
        </Field>
      </div>
    </section>
  );
}

/** A choice the dish is made with ("Bianco") reads as it is; an addition with a "+". */
function extraLabel(e: DraftExtra, product: StaffMenuProductDTO | undefined): string {
  const choice = product?.options.some(
    (g) => g.minSelect > 0 && g.options.some((o) => o.name.toLowerCase() === e.name.toLowerCase()),
  );
  return `${choice ? "" : "+"}${e.quantity > 1 ? `${e.quantity}× ` : ""}${e.name}`;
}

/** The first choice still to make on a line (rosso o bianco, the filling…), if any. */
function missingChoice(line: DraftLine, product: StaffMenuProductDTO | undefined): string | null {
  for (const g of product?.options ?? []) {
    if (g.minSelect <= 0) continue;
    const names = new Set(g.options.map((o) => o.name.toLowerCase()));
    if (line.extras.filter((e) => names.has(e.name.toLowerCase())).length < g.minSelect) return g.name;
  }
  return null;
}

function categoryOfLine(
  categories: MenuCategory[],
  line: Pick<DraftLine, "categoryId">,
): MenuCategory | null {
  return line.categoryId ? (categories.find((c) => c.id === line.categoryId) ?? null) : null;
}

/** Width of each action uncovered by a swipe ("Aggiunte", "Modifica"). */
const SWIPE_ACTION_PX = 92;
const LONG_PRESS_MS = 450;

/**
 * A comanda line that slides left (finger or mouse, or a long press) to uncover "Aggiunte" (a shot
 * of Disaronno in the spritz, extra mozzarella…) and "Modifica" (price, note).
 */
function SwipeToEdit({
  children,
  onEdit,
  onAdditions,
}: {
  children: ReactNode;
  onEdit: () => void;
  onAdditions: () => void;
}) {
  return (
    <Swipe
      className="rounded-xl ring-1 ring-line"
      surface="bg-canvas p-3"
      actions={[
        {
          label: "Aggiunte",
          icon: <PlusCircle className="size-5" />,
          className: "bg-jade-600 text-white",
          onClick: onAdditions,
        },
        {
          label: "Modifica",
          icon: <Pencil className="size-5" />,
          className: "bg-ink-900 text-white dark:bg-white dark:text-ink-900",
          onClick: onEdit,
        },
      ]}
    >
      {children}
    </Swipe>
  );
}

interface SwipeAction {
  label: string;
  icon: ReactNode;
  className: string;
  onClick: () => void;
}

/**
 * A row that slides left under the finger (or the mouse), or opens with a long press, to uncover
 * its actions, as in WhatsApp or Telegram. A tap on a row left open closes it.
 */
function Swipe({
  children,
  actions,
  className,
  surface,
}: {
  children: ReactNode;
  actions: SwipeAction[];
  /** The row's frame. */
  className?: string;
  /** The sliding part: its background (and padding). */
  surface: string;
}) {
  const openPx = SWIPE_ACTION_PX * actions.length;
  const [offset, setOffset] = useState(0);
  const [dragging, setDragging] = useState(false);
  const gesture = useRef<{
    x: number;
    y: number;
    from: number;
    horizontal: boolean | null;
    id: number;
  } | null>(null);
  const press = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** The click that ends a swipe or a long press does not open the line. */
  const swallowClick = useRef(false);
  const open = offset !== 0;

  const stopPress = () => {
    if (press.current) clearTimeout(press.current);
    press.current = null;
  };
  useEffect(() => stopPress, []);
  const act = (action: () => void) => () => {
    setOffset(0);
    action();
  };

  return (
    <li className={cn("relative overflow-hidden", open || dragging ? "bg-ink-900" : null, className)}>
      <div
        className={cn(
          "absolute inset-y-0 right-0 flex transition-[visibility]",
          !open && !dragging && "invisible delay-200",
        )}
        aria-hidden={!open}
      >
        {actions.map((a) => (
          <button
            key={a.label}
            type="button"
            tabIndex={open ? 0 : -1}
            onClick={act(a.onClick)}
            className={cn(
              "flex flex-col items-center justify-center gap-1 text-body-sm font-bold",
              a.className,
            )}
            style={{ width: SWIPE_ACTION_PX }}
          >
            {a.icon} {a.label}
          </button>
        ))}
      </div>
      <div
        className={cn(
          "relative touch-pan-y select-none [-webkit-touch-callout:none]",
          surface,
          !dragging && "transition-transform duration-200 ease-out",
        )}
        style={{ transform: `translateX(${offset}px)` }}
        onPointerDown={(e) => {
          if (e.pointerType === "mouse" && e.button !== 0) return;
          gesture.current = { x: e.clientX, y: e.clientY, from: offset, horizontal: null, id: e.pointerId };
          swallowClick.current = false;
          stopPress();
          press.current = setTimeout(() => {
            // Held still: uncover the actions.
            if (gesture.current?.horizontal === null && offset === 0) {
              gesture.current = null;
              swallowClick.current = true;
              haptics.select();
              setOffset(-openPx);
            }
          }, LONG_PRESS_MS);
        }}
        onPointerMove={(e) => {
          const g = gesture.current;
          if (!g || g.id !== e.pointerId) return;
          const dx = e.clientX - g.x;
          const dy = e.clientY - g.y;
          if (g.horizontal === null) {
            if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
            stopPress();
            g.horizontal = Math.abs(dx) > Math.abs(dy);
            if (!g.horizontal) return;
            e.currentTarget.setPointerCapture(e.pointerId);
            setDragging(true);
          }
          if (!g.horizontal) return;
          swallowClick.current = true;
          setOffset(Math.max(-openPx - 24, Math.min(0, g.from + dx)));
        }}
        onPointerUp={(e) => {
          stopPress();
          const g = gesture.current;
          gesture.current = null;
          setDragging(false);
          if (!g?.horizontal) return;
          const next = g.from + (e.clientX - g.x) < -openPx / 3 ? -openPx : 0;
          if (next !== 0 && g.from === 0) haptics.select();
          setOffset(next);
        }}
        onPointerCancel={() => {
          stopPress();
          gesture.current = null;
          setDragging(false);
          setOffset((o) => (o < -openPx / 3 ? -openPx : 0));
        }}
        onClickCapture={(e) => {
          if (swallowClick.current) {
            swallowClick.current = false;
            e.preventDefault();
            e.stopPropagation();
          } else if (open) {
            // A tap on a line left open closes it.
            e.preventDefault();
            e.stopPropagation();
            setOffset(0);
          }
        }}
        onContextMenu={(e) => e.preventDefault()}
      >
        {children}
      </div>
    </li>
  );
}

/* ------------------------------------------------------------------ one dish, changed as asked */

/** Pizza half and half: the other half, chosen among the pizzas of the menu. */
function HalfPicker({
  line,
  product,
  products,
  categories,
  update,
}: {
  line: DraftLine;
  product: StaffMenuProductDTO;
  products: ProductIndex;
  categories: MenuCategory[];
  update: (patch: Partial<DraftLine>) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const half = line.half ? products.get(line.half) : undefined;
  const pizzas = categories
    .filter(isPizzaSection)
    .flatMap((c) => c.products)
    .filter((p) => p.id !== product.id && p.isAvailable && p.variants.length === 0);
  const q = query.trim().toLowerCase();
  const shown = q ? pizzas.filter((p) => p.name.toLowerCase().includes(q)) : pizzas;
  return (
    <div>
      <p className="mb-2 text-body-sm font-semibold">
        Mezza e mezza <span className="font-normal text-fg-muted">· costa la metà più cara</span>
      </p>
      {half ? (
        <div className="flex items-center gap-2 rounded-xl bg-surface px-4 py-3 ring-1 ring-line">
          <span className="min-w-0 flex-1 text-body-sm">
            Metà <strong>{product.name}</strong> · metà <strong>{half.name}</strong>
          </span>
          <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
            Cambia
          </Button>
          <Button size="sm" variant="ghost" onClick={() => update({ half: null, priceCents: null })}>
            Intera
          </Button>
        </div>
      ) : !open ? (
        <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
          <Plus className="size-4" /> Scegli l&apos;altra metà
        </Button>
      ) : null}
      {open ? (
        <div className="mt-2 space-y-2">
          <Input
            type="search"
            aria-label="Cerca la pizza dell'altra metà"
            placeholder="Cerca la pizza…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoComplete="off"
          />
          <ul className="max-h-64 space-y-1 overflow-y-auto rounded-xl ring-1 ring-line">
            {shown.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  onClick={() => {
                    haptics.select();
                    update({ half: p.id, priceCents: null });
                    setOpen(false);
                    setQuery("");
                  }}
                  className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-body-sm hover:bg-surface-2"
                >
                  <span className="font-semibold">{p.name}</span>
                  <span className="text-fg-muted tabular-nums">{formatEuro(p.priceCents)}</span>
                </button>
              </li>
            ))}
            {shown.length === 0 ? (
              <li className="px-4 py-3 text-body-sm text-fg-muted">Nessuna pizza con questo nome.</li>
            ) : null}
          </ul>
          <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
            Annulla
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function LineEditor({
  line,
  product,
  products,
  categories,
  setDraft,
  onAdditions,
  onClose,
}: {
  line: DraftLine;
  /** Undefined: a line written by hand. */
  product: StaffMenuProductDTO | undefined;
  /** The whole menu (the other half of a pizza). */
  products: ProductIndex;
  categories: MenuCategory[];
  setDraft: SetDraft;
  /** Opens "Aggiunte" for this line (this window closes). */
  onAdditions: () => void;
  onClose: () => void;
}) {
  const update = (patch: Partial<DraftLine>) =>
    setDraft((d) => ({ ...d, lines: d.lines.map((l) => (l.key === line.key ? { ...l, ...patch } : l)) }));
  const written = !product;
  // Choices the dish is made of (the schiacciata's filling) are made here; the optional ones in "Aggiunte".
  const required = product?.options.filter((g) => g.minSelect > 0) ?? [];
  // A pizza with tomato can be made "bianca" (without it), unless it has its own base choice.
  const tomato = required.length
    ? null
    : (product?.ingredients.find((i) => i.toLowerCase() === "pomodoro") ?? null);
  const white = tomato !== null && line.removed.includes(tomato);
  const extrasCents = line.extras.reduce((t, e) => t + e.priceCents * e.quantity, 0);
  const listed = menuCents(line, product, products);
  const base = baseCents(line, product, products);
  // A pizza (its section prints as PIZZE): familiare, half and half, "come antipasto".
  const pizza =
    !!product &&
    product.variants.length === 0 &&
    categories.some((c) => isPizzaSection(c) && c.products.some((p) => p.id === product.id));
  const half = line.half ? products.get(line.half) : undefined;
  // Half and half: what can be left out of either half.
  const ingredients = [...new Set([...(product?.ingredients ?? []), ...(half?.ingredients ?? [])])].filter(
    (i) => i !== tomato,
  );

  const toggleRemoved = (ingredient: string) =>
    update({
      removed: line.removed.includes(ingredient)
        ? line.removed.filter((r) => r !== ingredient)
        : [...line.removed, ingredient],
    });
  /** A choice of the back office's "Opzioni" (a filling, a brand…): on or off, at its price. */
  const toggleOption = (
    group: StaffMenuProductDTO["options"][number],
    option: StaffMenuProductDTO["options"][number]["options"][number],
  ) => {
    const names = new Set(group.options.map((o) => o.name.toLowerCase()));
    const has = (name: string) => line.extras.some((e) => e.name.toLowerCase() === name.toLowerCase());
    if (has(option.name))
      return update({
        extras: line.extras.filter((e) => e.name.toLowerCase() !== option.name.toLowerCase()),
      });
    let extras = line.extras;
    if (group.maxSelect === 1) extras = extras.filter((e) => !names.has(e.name.toLowerCase()));
    else if (
      group.maxSelect > 1 &&
      extras.filter((e) => names.has(e.name.toLowerCase())).length >= group.maxSelect
    )
      return toast.error(`${group.name}: al massimo ${group.maxSelect}.`);
    if (extras.length >= 15) return toast.error("Al massimo 15 aggiunte per riga.");
    haptics.tap();
    update({ extras: [...extras, { name: option.name, priceCents: option.priceCents, quantity: 1 }] });
  };
  const addNote = (text: string) =>
    update({ notes: line.notes.trim() ? `${line.notes.trim()}, ${text.toLowerCase()}` : text });

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={product ? shownLine(line, product, products).name : line.name?.trim() || "Scritto a mano"}
      description={formatEuro(unitCents(line, product, products)) + (line.quantity > 1 ? " l'uno" : "")}
      size="md"
      footer={
        <div className="flex w-full flex-wrap items-center gap-2">
          <Button
            variant="danger"
            onClick={() => {
              setDraft((d) => ({ ...d, lines: d.lines.filter((l) => l.key !== line.key) }));
              onClose();
            }}
          >
            <Trash2 className="size-4" /> Togli
          </Button>
          <Button
            variant="secondary"
            onClick={() => {
              setDraft((d) => duplicateLine(d, line.key));
              toast.success("Riga duplicata: modificala dalla comanda");
              onClose();
            }}
          >
            <Copy className="size-4" /> Duplica
          </Button>
          <Button
            variant="dark"
            className="ml-auto"
            onClick={() => {
              if (written && !line.name?.trim()) return toast.error("Scrivi cosa hanno ordinato.");
              onClose();
            }}
          >
            Fatto
          </Button>
        </div>
      }
    >
      <div className="space-y-6 px-5 pb-4 sm:px-6">
        {written ? (
          <Field label="Cosa hanno ordinato">
            {(field) => (
              <Input
                {...field}
                value={line.name ?? ""}
                onChange={(e) => update({ name: e.target.value })}
                placeholder="Es. Pizza al metro"
                maxLength={80}
                autoComplete="off"
              />
            )}
          </Field>
        ) : null}

        <div className="flex items-center justify-between gap-3">
          <span className="text-body font-semibold">Quantità</span>
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => update({ quantity: Math.min(MAX_QUANTITY, line.quantity * 2) })}
              disabled={line.quantity * 2 > MAX_QUANTITY}
            >
              ×2
            </Button>
            <QuantityStepper
              value={line.quantity}
              max={MAX_QUANTITY}
              onChange={(quantity) => update({ quantity: Math.max(1, quantity) })}
            />
          </div>
        </div>

        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-body font-semibold">Prezzo a pezzo</p>
            <p className="text-caption text-fg-muted">
              {written
                ? "Scritto da te"
                : line.priceCents != null && line.priceCents !== listed
                  ? `Corretto a mano · menu ${formatEuro(listed ?? 0)}`
                  : "Del menu: correggilo se è sbagliato"}
              {line.extras.length ? " · aggiunte a parte" : ""}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {!written && line.priceCents != null && line.priceCents !== listed ? (
              <Button size="sm" variant="ghost" onClick={() => update({ priceCents: null })}>
                <RotateCcw className="size-4" /> Menu
              </Button>
            ) : null}
            <PriceField
              // Another size or brand starts from its own price.
              key={`price-${line.variantId ?? ""}`}
              cents={base}
              label="Prezzo a pezzo in euro"
              className="h-10 w-24 text-body"
              onChange={(cents) => update({ priceCents: !written && cents === listed ? null : cents })}
            />
          </div>
        </div>

        {written ? (
          <CategoryPicker
            categories={categories}
            value={line.categoryId ?? null}
            onChange={(categoryId) => update({ categoryId })}
            allowNone
          />
        ) : null}

        {product && product.variants.length > 0 ? (
          <div>
            <p className="mb-2 text-body-sm font-semibold">Scegli</p>
            <div className="flex flex-wrap gap-2">
              {product.variants.map((v) => (
                <Chip
                  tone="ink"
                  key={v.id}
                  selected={v.id === line.variantId}
                  disabled={!v.isAvailable}
                  onClick={() => {
                    haptics.select();
                    // Another size or brand has its own price: a correction does not carry over.
                    update({ variantId: v.id, priceCents: null });
                  }}
                >
                  {v.name} · {formatEuro(v.priceCents)}
                </Chip>
              ))}
            </div>
          </div>
        ) : null}

        {required.map((group) => (
          <div key={group.id}>
            <p className="mb-2 text-body-sm font-semibold">
              {group.name}{" "}
              <span className="font-normal text-fg-muted">
                · {group.maxSelect === 1 ? "scegline uno" : "tocca per aggiungere o togliere"}
              </span>
            </p>
            <div className="flex flex-wrap gap-2">
              {group.options.map((option) => {
                const on = line.extras.some((e) => e.name.toLowerCase() === option.name.toLowerCase());
                return (
                  <Chip
                    tone="ink"
                    key={option.id}
                    selected={on}
                    disabled={!option.isAvailable && !on}
                    onClick={() => toggleOption(group, option)}
                  >
                    {on ? null : <Plus className="size-3.5" />}
                    {option.name}
                    {option.priceCents ? (
                      <span className="text-caption font-normal opacity-80">
                        +{formatEuro(option.priceCents)}
                      </span>
                    ) : null}
                  </Chip>
                );
              })}
            </div>
          </div>
        ))}

        {tomato ? (
          <div>
            <p className="mb-2 text-body-sm font-semibold">Base</p>
            <div className="flex flex-wrap gap-2">
              <Chip
                tone="ink"
                selected={!white}
                onClick={() => update({ removed: line.removed.filter((r) => r !== tomato) })}
              >
                Rossa
              </Chip>
              <Chip
                tone="ink"
                selected={white}
                onClick={() => {
                  haptics.select();
                  update({ removed: [...line.removed.filter((r) => r !== tomato), tomato] });
                }}
              >
                Bianca (senza pomodoro)
              </Chip>
            </div>
          </div>
        ) : null}

        {pizza && product ? (
          <>
            <div>
              <p className="mb-2 text-body-sm font-semibold">Formato</p>
              <div className="flex flex-wrap gap-2">
                <Chip
                  tone="ink"
                  selected={!line.family}
                  onClick={() => update({ family: false, priceCents: null })}
                >
                  Normale
                </Chip>
                <Chip
                  tone="ink"
                  selected={!!line.family}
                  onClick={() => {
                    haptics.select();
                    update({ family: true, priceCents: null });
                  }}
                >
                  Familiare
                </Chip>
              </div>
              {line.family ? (
                <p className="mt-2 text-caption text-fg-muted">
                  Familiare: {half ? "le due metà" : "due volte la pizza"} +{" "}
                  {formatEuro(FAMILY_SURCHARGE_CENTS)}.
                </p>
              ) : null}
            </div>
            <HalfPicker
              line={line}
              product={product}
              products={products}
              categories={categories}
              update={update}
            />
            <div>
              <p className="mb-2 text-body-sm font-semibold">È come antipasto?</p>
              <div className="flex flex-wrap gap-2">
                <Chip tone="ink" selected={!line.asStarter} onClick={() => update({ asStarter: false })}>
                  No
                </Chip>
                <Chip
                  tone="ink"
                  selected={!!line.asStarter}
                  onClick={() => {
                    haptics.select();
                    update({ asStarter: true });
                  }}
                >
                  Sì, come antipasto
                </Chip>
              </div>
              {line.asStarter ? (
                <p className="mt-2 text-caption text-fg-muted">Esce in comanda insieme agli antipasti.</p>
              ) : null}
            </div>
          </>
        ) : null}

        {ingredients.length > 0 ? (
          <div>
            <p className="mb-2 text-body-sm font-semibold">
              Togli <span className="font-normal text-fg-muted">· tocca per «senza»</span>
            </p>
            <div className="flex flex-wrap gap-2">
              {ingredients.map((ingredient) => {
                const off = line.removed.includes(ingredient);
                return (
                  <button
                    key={ingredient}
                    type="button"
                    aria-pressed={off}
                    onClick={() => toggleRemoved(ingredient)}
                    className={cn(
                      "inline-flex h-9 tap items-center gap-1.5 rounded-full px-3.5 text-body-sm font-semibold ring-1 transition-colors",
                      off
                        ? "bg-danger-soft text-danger ring-danger/40"
                        : "bg-surface text-fg ring-line hover:bg-surface-2",
                    )}
                  >
                    {off ? <X className="size-3.5" /> : null}
                    {off ? `Senza ${ingredient.toLowerCase()}` : ingredient}
                  </button>
                );
              })}
            </div>
          </div>
        ) : null}

        <div className="flex items-center justify-between gap-3 rounded-xl bg-surface px-4 py-3 ring-1 ring-line">
          <div className="min-w-0">
            <p className="text-body-sm font-semibold">Aggiunte</p>
            <p className="truncate text-caption text-fg-muted">
              {line.extras.length
                ? `${line.extras.map((e) => `+${e.name}`).join(", ")} · +${formatEuro(extrasCents)}`
                : isPizza(categories, product)
                  ? "Salame piccante, bufala, rucola…"
                  : "Disaronno nello spritz, mozzarella in più…"}
            </p>
          </div>
          <Button size="sm" variant="secondary" onClick={onAdditions}>
            <PlusCircle className="size-4" /> {line.extras.length ? "Cambia" : "Aggiungi"}
          </Button>
        </div>

        <div>
          <Field label="Nota per questo prodotto" optional>
            {(field) => (
              <Textarea
                {...field}
                value={line.notes}
                onChange={(e) => update({ notes: e.target.value })}
                placeholder="Es. ben cotta, tagliata a spicchi"
                maxLength={200}
                className="min-h-20"
              />
            )}
          </Field>
          <div className="mt-2 flex flex-wrap gap-2">
            {NOTE_SHORTCUTS.map((n) => (
              <Chip tone="ink" key={n} className="h-8 px-3 text-caption" onClick={() => addNote(n)}>
                {n}
              </Chip>
            ))}
          </div>
        </div>
      </div>
    </Dialog>
  );
}

/** Where a line goes in the menu: its section (printers and heading); "Altro" only for a written line. */
function CategoryPicker({
  categories,
  value,
  onChange,
  allowNone = false,
}: {
  categories: MenuCategory[];
  value: string | null;
  onChange: (categoryId: string | null) => void;
  allowNone?: boolean;
}) {
  return (
    <div>
      <p className="mb-2 text-body-sm font-semibold">
        Sezione del menu <span className="font-normal text-fg-muted">· decide dove si stampa</span>
      </p>
      <div className="flex flex-wrap gap-2">
        {categories.map((c) => (
          <Chip tone="ink" key={c.id} selected={value === c.id} onClick={() => onChange(c.id)}>
            {c.name}
          </Chip>
        ))}
        {allowNone ? (
          <Chip tone="ink" selected={value === null} onClick={() => onChange(null)}>
            Altro
          </Chip>
        ) : null}
      </div>
      <p className="mt-2 text-caption text-fg-muted">
        Esce dove escono i prodotti di quella sezione (le pizze anche in pizzeria).
        {allowNone ? " «Altro» esce solo dove si stampa tutto, cioè al bancone." : ""}
      </p>
    </div>
  );
}

/**
 * "Scrivi qui" / "Aggiungi al menu": something the menu does not have. Written by hand for this
 * comanda only, or saved in the menu (in its section, at its price) and found next time by searching.
 */
function WriteDialog({
  initialName,
  initialCategoryId,
  initialSave,
  categories,
  onAdd,
  onSaved,
  onClose,
}: {
  initialName: string;
  initialCategoryId: string | null;
  initialSave: boolean;
  categories: MenuCategory[];
  onAdd: (line: {
    name: string;
    priceCents: number;
    quantity: number;
    categoryId: string | null;
    notes: string;
  }) => void;
  onSaved: (
    added: { categoryId: string; product: StaffMenuProductDTO },
    quantity: number,
    notes: string,
  ) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState(initialName);
  const [price, setPrice] = useState("");
  const [quantity, setQuantity] = useState(1);
  const [categoryId, setCategoryId] = useState<string | null>(initialCategoryId);
  const [notes, setNotes] = useState("");
  const [save, setSave] = useState(initialSave);
  const saving = useMutation({
    mutationFn: (input: { name: string; priceCents: number; categoryId: string }) =>
      api.admin.orders.addToMenu(input),
    onSuccess: (added) => onSaved(added, quantity, notes.trim()),
    onError: (e) => {
      haptics.error();
      toast.error(
        e instanceof ApiError ? e.message : "Non aggiunto al menu: controlla la connessione e riprova.",
      );
    },
  });

  const submit = () => {
    if (!name.trim()) return toast.error(save ? "Scrivi il nome." : "Scrivi cosa hanno ordinato.");
    if (!price.trim()) return toast.error(save ? "Scrivi il prezzo." : "Scrivi il prezzo (0 se è offerto).");
    const priceCents = parseEuro(price);
    if (priceCents === null) return toast.error("Prezzo non valido: es. 6,50");
    if (!save) return onAdd({ name, priceCents, quantity, categoryId, notes: notes.trim() });
    if (!categoryId) return toast.error("Scegli in quale sezione del menu metterlo.");
    saving.mutate({ name: name.trim(), priceCents, categoryId });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !saving.isPending && onClose()}
      title={save ? "Aggiungi al menu" : "Scrivi qui"}
      description={save ? "Resta nel menu: la prossima volta lo trovi cercando" : "Solo per questa comanda"}
      size="md"
      footer={
        <div className="flex w-full items-center gap-2">
          <Button variant="secondary" onClick={onClose} disabled={saving.isPending}>
            Annulla
          </Button>
          <Button variant="dark" className="ml-auto min-w-0" onClick={submit} loading={saving.isPending}>
            <Plus className="size-4" /> {save ? "Salva e aggiungi" : "Aggiungi alla comanda"}
          </Button>
        </div>
      }
    >
      <form
        className="space-y-6 px-5 pb-4 sm:px-6"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <Field label={save ? "Nome del prodotto" : "Cosa hanno ordinato"}>
          {(field) => (
            <Input
              {...field}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={save ? "Es. Martini Spritz" : "Es. Pizza al metro, Amaro della casa"}
              maxLength={80}
              autoComplete="off"
              autoFocus={!initialName}
            />
          )}
        </Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label={save ? "Prezzo" : "Prezzo a pezzo"}>
            {(field) => (
              <div className="relative">
                <Input
                  {...field}
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                  inputMode="decimal"
                  placeholder="0,00"
                  className="pr-8 text-right tabular-nums"
                  autoFocus={!!initialName}
                />
                <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-body-sm text-fg-muted">
                  €
                </span>
              </div>
            )}
          </Field>
          <div>
            <p className="mb-1.5 text-body-sm font-semibold">Quantità</p>
            <QuantityStepper
              value={quantity}
              max={MAX_QUANTITY}
              onChange={(q) => setQuantity(Math.max(1, q))}
            />
          </div>
        </div>
        <label className="flex cursor-pointer items-center gap-3 rounded-xl bg-surface px-4 py-3 ring-1 ring-line">
          <span className="min-w-0 flex-1">
            <span className="block text-body-sm font-semibold">Salvalo anche nel menu</span>
            <span className="block text-caption text-fg-muted">
              Così il menu si completa da solo. Foto e descrizione si aggiungono da Menu.
            </span>
          </span>
          <Switch
            checked={save}
            onCheckedChange={(on) => {
              setSave(on);
            }}
            aria-label="Salvalo anche nel menu"
          />
        </label>
        <CategoryPicker
          categories={categories}
          value={categoryId}
          onChange={setCategoryId}
          allowNone={!save}
        />
        <Field label="Nota" optional>
          {(field) => (
            <Textarea
              {...field}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Es. ben cotta"
              maxLength={200}
              className="min-h-16"
            />
          )}
        </Field>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}

/**
 * "Aggiunte": what goes on top of a dish or a drink, each at its price (a shot of Disaronno or of gin
 * in the spritz, more mozzarella). Several at once; applied on "Conferma". The comanda then reads
 * "1× Aperol Spritz (+Disaronno)".
 */
function AdditionsDialog({
  line,
  product,
  products,
  toppings,
  drink,
  setDraft,
  onClose,
}: {
  line: DraftLine;
  product: StaffMenuProductDTO | undefined;
  products: ProductIndex;
  /** A pizza: the salumi and the rest that go on top, instead of the bar's optional additions. */
  toppings: StaffMenuDTO["pizzaExtras"] | null;
  /** A drink: what is written in starts free ("+ limone"). */
  drink: boolean;
  setDraft: SetDraft;
  onClose: () => void;
}) {
  const [extras, setExtras] = useState<DraftExtra[]>(line.extras);
  const [name, setName] = useState("");
  const [price, setPrice] = useState(euroInput(drink ? 0 : DEFAULT_EXTRA_CENTS));
  // On a pizza all its own options ("Rosso o Bianco", the schiacciata's ripieni at their prices),
  // never the bar's additions (Disaronno, vodka).
  const groups = (product?.options ?? []).filter((g) => !toppings || !g.bar || g.minSelect > 0);
  const inGroups = (n: string) =>
    groups.some((g) => g.options.some((o) => o.name.toLowerCase() === n.toLowerCase()));
  const doubles = (product?.ingredients ?? []).filter((i) => !inGroups(i));
  const onTop = (toppings ?? []).filter(
    (t) => !inGroups(t.name) && !doubles.some((i) => i.toLowerCase() === t.name.toLowerCase()),
  );
  const has = (n: string) => extras.some((e) => e.name.toLowerCase() === n.toLowerCase());
  const extrasCents = extras.reduce((t, e) => t + e.priceCents * e.quantity, 0);
  const unit = baseCents(line, product, products) + extrasCents;

  const toggle = (n: string, priceCents: number, group?: StaffMenuProductDTO["options"][number]) => {
    if (has(n)) return setExtras(extras.filter((e) => e.name.toLowerCase() !== n.toLowerCase()));
    let next = extras;
    if (group) {
      const names = new Set(group.options.map((o) => o.name.toLowerCase()));
      if (group.maxSelect === 1) next = next.filter((e) => !names.has(e.name.toLowerCase()));
      else if (
        group.maxSelect > 1 &&
        next.filter((e) => names.has(e.name.toLowerCase())).length >= group.maxSelect
      )
        return toast.error(`${group.name}: al massimo ${group.maxSelect}.`);
    }
    if (next.length >= 15) return toast.error("Al massimo 15 aggiunte per riga.");
    haptics.tap();
    setExtras([...next, { name: n, priceCents, quantity: 1 }]);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title={`Aggiunte · ${lineName(line, product) || "riga"}`}
      description={`${formatEuro(unit)} a pezzo${extrasCents ? `, aggiunte +${formatEuro(extrasCents)}` : ""}`}
      size="md"
      footer={
        <div className="flex w-full items-center gap-2">
          <Button variant="secondary" onClick={onClose}>
            Annulla
          </Button>
          <Button
            variant="dark"
            className="ml-auto"
            onClick={() => {
              setDraft((d) => ({
                ...d,
                lines: d.lines.map((l) => (l.key === line.key ? { ...l, extras } : l)),
              }));
              haptics.success();
              onClose();
            }}
          >
            Conferma · {formatEuro(unit * line.quantity)}
          </Button>
        </div>
      }
    >
      <div className="space-y-6 px-5 pb-4 sm:px-6">
        {groups.map((group) => (
          <div key={group.id}>
            <p className="mb-2 text-body-sm font-semibold">
              {group.name}{" "}
              <span className="font-normal text-fg-muted">
                · {group.maxSelect === 1 ? "scegline uno" : "puoi sceglierne più di uno"}
              </span>
            </p>
            <div className="flex flex-wrap gap-2">
              {group.options.map((o) => {
                const on = has(o.name);
                return (
                  <Chip
                    tone="ink"
                    key={o.id}
                    selected={on}
                    disabled={!o.isAvailable && !on}
                    onClick={() => toggle(o.name, o.priceCents, group)}
                  >
                    {on ? null : <Plus className="size-3.5" />}
                    {o.name}
                    {o.priceCents ? (
                      <span className="text-caption font-normal opacity-80">+{formatEuro(o.priceCents)}</span>
                    ) : null}
                  </Chip>
                );
              })}
            </div>
          </div>
        ))}

        {doubles.length ? (
          <div>
            <p className="mb-2 text-body-sm font-semibold">
              In più <span className="font-normal text-fg-muted">· un ingrediente doppio</span>
            </p>
            <div className="flex flex-wrap gap-2">
              {doubles.map((i) => {
                const on = has(i);
                return (
                  <Chip
                    tone="ink"
                    key={i}
                    selected={on}
                    onClick={() => toggle(i, parseEuro(price) ?? DEFAULT_EXTRA_CENTS)}
                  >
                    {on ? null : <Plus className="size-3.5" />}
                    {i}
                  </Chip>
                );
              })}
            </div>
          </div>
        ) : null}

        {onTop.length ? (
          <div>
            <p className="mb-2 text-body-sm font-semibold">
              Sulla pizza{" "}
              <span className="font-normal text-fg-muted">
                · senza prezzo segnato vale quello scritto sotto
              </span>
            </p>
            <div className="flex flex-wrap gap-2">
              {onTop.map((t) => {
                const on = has(t.name);
                return (
                  <Chip
                    tone="ink"
                    key={t.name}
                    selected={on}
                    onClick={() => toggle(t.name, t.priceCents ?? parseEuro(price) ?? DEFAULT_EXTRA_CENTS)}
                  >
                    {on ? null : <Plus className="size-3.5" />}
                    {t.name}
                    {t.priceCents ? (
                      <span className="text-caption font-normal opacity-80">+{formatEuro(t.priceCents)}</span>
                    ) : null}
                  </Chip>
                );
              })}
            </div>
          </div>
        ) : null}

        <div>
          <p className="mb-2 text-body-sm font-semibold">
            Altro <span className="font-normal text-fg-muted">· scrivi cosa e quanto costa</span>
          </p>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const cents = parseEuro(price);
              if (!name.trim()) return;
              if (cents === null) return toast.error("Prezzo non valido: es. 1,50");
              // One of the dish's own options written by hand: at its price.
              if (!has(name.trim())) toggle(name.trim(), ownPriceOf(product, name) ?? cents);
              setName("");
            }}
          >
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={
                toppings ? "Es. Nduja, Patatine" : drink ? "Es. Limone, Ghiaccio" : "Es. Disaronno, Panna"
              }
              maxLength={60}
              className="min-w-0 flex-1"
              aria-label="Cosa aggiungere"
            />
            <Input
              value={price}
              onChange={(e) => setPrice(e.target.value)}
              inputMode="decimal"
              className="w-20 text-right tabular-nums"
              aria-label="Prezzo dell'aggiunta in euro"
            />
            <Button
              type="submit"
              variant="secondary"
              size="icon"
              aria-label="Aggiungi"
              disabled={!name.trim()}
            >
              <Plus className="size-5" />
            </Button>
          </form>
        </div>

        {extras.length ? (
          <div>
            <p className="mb-2 text-body-sm font-semibold">Scelte</p>
            <ul className="space-y-2">
              {extras.map((extra, index) => (
                <li
                  key={`${extra.name}-${index}`}
                  className="flex items-center gap-2 rounded-lg bg-surface px-3 py-2 ring-1 ring-line"
                >
                  <span className="min-w-0 flex-1 truncate text-body-sm font-semibold text-jade-600">
                    + {extra.name}
                  </span>
                  <QuantityStepper
                    size="sm"
                    removable
                    min={0}
                    max={5}
                    value={extra.quantity}
                    label={`Quantità di ${extra.name}`}
                    onChange={(q) =>
                      setExtras(
                        q <= 0
                          ? extras.filter((_, i) => i !== index)
                          : extras.map((e, i) => (i === index ? { ...e, quantity: q } : e)),
                      )
                    }
                  />
                  <PriceField
                    cents={extra.priceCents}
                    label={`Prezzo di ${extra.name}`}
                    onChange={(priceCents) =>
                      setExtras(extras.map((e, i) => (i === index ? { ...e, priceCents } : e)))
                    }
                  />
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <p className="text-caption text-fg-muted">Niente aggiunte: tocca quello che vogliono in più.</p>
        )}
      </div>
    </Dialog>
  );
}

/** Price typed as "1,50": applied when the field is left. */
function PriceField({
  cents,
  label,
  onChange,
  className,
}: {
  cents: number;
  label: string;
  onChange: (cents: number) => void;
  className?: string;
}) {
  const [text, setText] = useState(euroInput(cents));
  const [shown, setShown] = useState(cents);
  const [editing, setEditing] = useState(false);
  // A price changed from outside (another size chosen, "Menu" pressed) shows, unless typing.
  if (!editing && cents !== shown) {
    setShown(cents);
    setText(euroInput(cents));
  }
  return (
    <span className="relative">
      <input
        value={text}
        onFocus={() => setEditing(true)}
        // Saved as it is typed: on a phone "Fatto" can close the window before the field loses focus.
        onChange={(e) => {
          setText(e.target.value);
          const parsed = parseEuro(e.target.value);
          // An empty field while retyping is not a price of 0.
          if (parsed !== null && e.target.value.trim()) onChange(parsed);
        }}
        onBlur={() => {
          setEditing(false);
          const parsed = parseEuro(text);
          if (parsed === null) setText(euroInput(cents));
          else {
            onChange(parsed);
            setText(euroInput(parsed));
          }
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
        }}
        inputMode="decimal"
        aria-label={label}
        className={cn(
          "h-8 w-20 rounded-md bg-canvas pr-6 pl-2 text-right text-body-sm tabular-nums ring-1 ring-line focus:ring-2 focus:ring-ink-900 focus:outline-none dark:focus:ring-white",
          className,
        )}
      />
      <span className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 text-caption text-fg-muted">
        €
      </span>
    </span>
  );
}
