"use client";

import { formatEuro } from "@lepalme/domain";
import type { StaffMenuDTO } from "@lepalme/types";
import { CircleCheck, CircleX, MessageSquareText, Pencil, Send, TriangleAlert } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/input";
import { haptics } from "@/lib/haptics";
import { lineKind, productOf, shownLine, unitCents, type ProductIndex } from "./draft";
import { fold, parseQuick, type QuickDraftLine, type QuickLine, type QuickOrder } from "./quick";

const EXAMPLE = [
  "1 familiare 1/2 margherita con wurstel e 1/2 capricciosa - carciofi",
  "1 margherita + patatine",
  "2 coca, 1 fanta",
  "4 coperti",
].join("\n");

/** The table written ("tavolo 5"): the one in the room on screen first, then any room. */
export function tableOf(
  rooms: StaffMenuDTO["rooms"],
  label: string,
  roomId: string | null,
): { id: string; roomId: string; name: string } | null {
  const all = rooms.flatMap((r) =>
    r.tables
      .filter((t) => t.isActive && fold(t.label) === fold(label))
      .map((t) => ({ id: t.id, roomId: r.id, name: `${r.name} · Tavolo ${t.label}` })),
  );
  return all.find((t) => t.roomId === roomId) ?? (all.length === 1 ? all[0]! : null);
}

/** "Scrivi la comanda": above the menu, like the box of a chat. */
export function QuickBar({ pending, onOpen }: { pending: boolean; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full tap items-center gap-3 rounded-2xl bg-ink-900 px-4 py-3.5 text-left text-white transition-opacity hover:opacity-95 dark:bg-white dark:text-ink-900"
    >
      <MessageSquareText className="size-5 shrink-0" />
      <span className="min-w-0 flex-1">
        <span className="block text-body font-semibold">Scrivi la comanda</span>
        <span className="block truncate text-caption opacity-70">
          {pending ? "Ci sono righe da correggere" : "Come un messaggio: «1 margherita + patatine»"}
        </span>
      </span>
      <Send className="size-4.5 shrink-0 opacity-80" />
    </button>
  );
}

/**
 * The comanda typed one dish per line; "Leggi" shows what was understood (dish, size, additions,
 * what is left out, price, any doubt) before it goes in the comanda.
 */
export function QuickDialog({
  menu,
  text,
  roomId,
  onText,
  pricesFor,
  onAdd,
  onClose,
}: {
  menu: StaffMenuDTO;
  /** Kept by the page: what was not understood is still here to correct. */
  text: string;
  /** The room on screen: "tavolo 5" is looked for there first. */
  roomId: string | null;
  onText: (text: string) => void;
  /** Prices as they will be (drinks "servito" at a table with a pizza). */
  pricesFor: (lines: QuickDraftLine[], takeaway: boolean) => ProductIndex;
  onAdd: (order: QuickOrder) => void;
  onClose: () => void;
}) {
  const [read, setRead] = useState<QuickOrder | null>(null);
  const understood = useMemo(() => read?.lines.flatMap((l) => (l.line ? [l.line] : [])) ?? [], [read]);
  const products = useMemo(
    () => (read ? pricesFor(understood, !!read.takeaway) : null),
    // pricesFor follows the comanda on screen: the summary keeps the prices it was read with.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [read, understood],
  );
  const total =
    products &&
    understood.reduce(
      (t, l) => t + unitCents({ ...l, key: "" }, productOf(products, l), products) * l.quantity,
      0,
    );
  const count = understood.reduce((n, l) => n + l.quantity, 0);
  const table = read?.table ? tableOf(menu.rooms, read.table, roomId) : null;

  const readText = () => {
    if (!text.trim()) return;
    haptics.tap();
    setRead(parseQuick(text, menu));
  };

  if (!read)
    return (
      <Dialog
        open
        onOpenChange={(open) => !open && onClose()}
        title="Scrivi la comanda"
        description="Un piatto per riga, come un messaggio; poi «Leggi» e controlli."
        size="md"
        footer={
          <div className="flex w-full items-center gap-2">
            <Button variant="secondary" onClick={onClose}>
              Annulla
            </Button>
            <Button variant="dark" className="ml-auto" disabled={!text.trim()} onClick={readText}>
              <Send className="size-4.5" /> Leggi
            </Button>
          </div>
        }
      >
        <div className="space-y-3 px-5 pb-4 sm:px-6">
          <Textarea
            autoFocus
            value={text}
            onChange={(e) => onText(e.target.value)}
            rows={8}
            placeholder={EXAMPLE}
            aria-label="La comanda scritta"
            className="min-h-52 text-body"
            spellCheck={false}
          />
          <details className="rounded-xl bg-surface px-4 py-3 text-body-sm ring-1 ring-line">
            <summary className="cursor-pointer font-semibold">Come scrivere</summary>
            <ul className="mt-2 space-y-1.5 text-fg-muted">
              <li>
                <b className="text-fg">con …</b> o <b className="text-fg">+ …</b> è un&apos;aggiunta,{" "}
                <b className="text-fg">senza …</b> o <b className="text-fg">- …</b> si toglie.
              </li>
              <li>
                <b className="text-fg">capricciosa + 3 wurstel interi - mozzarella (in metà pizza)</b>: quanti
                e come, scritto così sulla comanda. Sulle bevande il limone è gratis.
              </li>
              <li>
                <b className="text-fg">familiare</b>, <b className="text-fg">1/2 margherita e 1/2 diavola</b>,{" "}
                <b className="text-fg">margherita/diavola</b> (metà e metà),{" "}
                <b className="text-fg">come antipasto</b>, <b className="text-fg">bianca</b>.
              </li>
              <li>
                Formati: <b className="text-fg">patatine grandi</b>,{" "}
                <b className="text-fg">gin tonic bombay</b>.
              </li>
              <li>
                Una riga che comincia con <b className="text-fg">+</b> o <b className="text-fg">senza</b> va
                sul piatto sopra.
              </li>
              <li>
                <b className="text-fg">2 capricciose (1 senza pomodoro)</b>: una capricciosa e una senza
                pomodoro.
              </li>
              <li>
                <b className="text-fg">4 coperti</b>, <b className="text-fg">tavolo 5</b>,{" "}
                <b className="text-fg">asporto Mario 20:30</b>, <b className="text-fg">nota: …</b>
              </li>
            </ul>
          </details>
        </div>
      </Dialog>
    );

  const extra = [
    read.takeaway
      ? `Asporto${read.takeaway.name ? ` · ${read.takeaway.name}` : ""}${read.takeaway.pickupTime ? ` · alle ${read.takeaway.pickupTime}` : ""}`
      : null,
    !read.takeaway && read.table ? (table ? table.name : `Tavolo ${read.table}: non c'è`) : null,
    read.covers !== null ? `${read.covers} coperti` : null,
    ...read.notes.map((n) => `Nota: ${n}`),
  ].filter((x): x is string => !!x);
  const missing = read.lines.filter((l) => !l.line).length;

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title="Ho capito così"
      description={
        count
          ? `${count} ${count === 1 ? "piatto" : "piatti"} · ${formatEuro(total ?? 0)}${missing ? ` · ${missing} da correggere` : ""}`
          : "Non ho trovato piatti del menu: correggi e rileggi."
      }
      size="md"
      footer={
        <div className="flex w-full items-center gap-2">
          <Button variant="secondary" onClick={() => setRead(null)}>
            <Pencil className="size-4" /> Correggi
          </Button>
          <Button
            variant="success"
            className="ml-auto"
            disabled={!count && !extra.length}
            onClick={() => onAdd(read)}
          >
            {count ? `Metti in comanda · ${formatEuro(total ?? 0)}` : "Va bene"}
          </Button>
        </div>
      }
    >
      <div className="space-y-3 px-5 pb-4 sm:px-6">
        {extra.length ? (
          <ul className="space-y-1 rounded-xl bg-surface px-4 py-3 text-body-sm font-semibold ring-1 ring-line">
            {extra.map((x) => (
              <li key={x} className={x.endsWith("non c'è") ? "text-danger" : undefined}>
                {x}
              </li>
            ))}
          </ul>
        ) : null}
        <ul
          aria-label="Piatti capiti"
          className="divide-y divide-line overflow-hidden rounded-xl bg-surface ring-1 ring-line"
        >
          {read.lines.map((q, i) => (
            <QuickRow key={i} q={q} products={products!} />
          ))}
        </ul>
        {missing ? (
          <p className="text-caption text-fg-muted">
            Le righe in rosso non vanno in comanda: restano scritte, le correggi dopo.
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

function QuickRow({ q, products }: { q: QuickLine; products: ProductIndex }) {
  if (!q.line)
    return (
      <li className="flex gap-3 px-4 py-3">
        <CircleX className="mt-0.5 size-5 shrink-0 text-danger" />
        <div className="min-w-0 flex-1">
          <p className="text-body-sm font-semibold">«{q.text}»</p>
          <p className="text-caption font-semibold text-danger">{q.doubts.join(" · ")}</p>
        </div>
      </li>
    );
  const line = { ...q.line, key: "" };
  const product = productOf(products, line);
  const shown = shownLine(line, product, products);
  const kind = lineKind(line);
  const size = product?.variants.find((v) => v.id === line.variantId)?.name;
  return (
    <li className="flex gap-3 px-4 py-3">
      {q.doubts.length ? (
        <TriangleAlert className="mt-0.5 size-5 shrink-0 text-saffron-700" aria-label="Da controllare" />
      ) : (
        <CircleCheck className="mt-0.5 size-5 shrink-0 text-success" aria-label="Capito" />
      )}
      <div className="min-w-0 flex-1">
        <p className="text-body font-semibold">
          {line.quantity}× {shown.name}
          {size ? <span className="font-normal text-fg-muted"> · {size}</span> : null}
        </p>
        {kind ? <p className="text-caption font-semibold">{kind}</p> : null}
        {shown.extras.map((e) => (
          <span key={e.name} className="block text-caption font-semibold text-success">
            + {e.quantity > 1 ? `${e.quantity}× ` : ""}
            {e.name}
            {e.priceCents ? ` (${formatEuro(e.priceCents)})` : ""}
          </span>
        ))}
        {line.removed.map((r) => (
          <span key={r} className="block text-caption font-semibold text-danger">
            Senza {r.toLowerCase()}
          </span>
        ))}
        {line.notes ? <span className="block text-caption text-fg-muted">Nota: {line.notes}</span> : null}
        {q.doubts.map((d) => (
          <span key={d} className="block text-caption font-semibold text-saffron-700">
            {d}
          </span>
        ))}
        <span className="mt-1 block truncate text-caption text-fg-subtle">«{q.text}»</span>
      </div>
      <span className="shrink-0 text-body-sm font-semibold tabular-nums">
        {formatEuro(unitCents(line, product, products) * line.quantity)}
      </span>
    </li>
  );
}
