"use client";

import { FAMILY_SURCHARGE_CENTS, formatEuro, pizzaPriceCents } from "@lepalme/domain";
import type { StaffMenuDTO, StaffMenuProductDTO } from "@lepalme/types";
import { Plus, X } from "lucide-react";
import { useMemo, useState } from "react";
import { Chip } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toaster";
import { haptics } from "@/lib/haptics";
import {
  DEFAULT_EXTRA_CENTS,
  euroInput,
  isPizzaSection,
  onHalf,
  ownPriceOf,
  parseEuro,
  type DraftExtra,
} from "./draft";

type MenuCategory = StaffMenuDTO["categories"][number];
type Toppings = StaffMenuDTO["pizzaExtras"];

/** At most this many additions on each half (a line takes 15 in all, choices included). */
const MAX_PER_HALF = 6;

/** "Pizza familiare", at the top of the pizzas in the menu. */
export function FamilyRow({ count, onClick }: { count: number; onClick: () => void }) {
  return (
    <li>
      <button
        type="button"
        onClick={onClick}
        className="flex w-full tap items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-surface-2"
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-body font-semibold">Pizza familiare</span>
          <span className="mt-0.5 line-clamp-2 text-caption text-fg-muted">
            Una pizza o metà e metà, con le aggiunte · le due metà + {formatEuro(FAMILY_SURCHARGE_CENTS)}
          </span>
        </span>
        <span
          className={
            count
              ? "grid size-9 shrink-0 place-items-center rounded-full bg-ink-900 text-body-sm font-bold text-white tabular-nums dark:bg-white dark:text-ink-900"
              : "grid size-9 shrink-0 place-items-center rounded-full bg-surface-3 text-fg"
          }
          aria-label={count ? `${count} in comanda` : "Aggiungi"}
        >
          {count || <Plus className="size-4.5" />}
        </span>
      </button>
    </li>
  );
}

interface Half {
  product: StaffMenuProductDTO;
  extras: DraftExtra[];
}

/** A choice the pizza must have ("Rossa o Bianca"): it is not an addition on one half. */
const isChoice = (product: StaffMenuProductDTO, name: string) =>
  product.options.some(
    (g) => g.minSelect > 0 && g.options.some((o) => o.name.toLowerCase() === name.toLowerCase()),
  );

/**
 * "Pizza familiare": a whole pizza, or two halves, chosen among all the pizzas of the menu, each
 * with its own additions. The price adds itself up: the two halves (or the pizza twice) + the
 * surcharge, plus the additions.
 */
export function FamilyDialog({
  categories,
  toppings,
  onAdd,
  onClose,
}: {
  /** The menu, at the prices of this comanda (table or takeaway). */
  categories: MenuCategory[];
  toppings: Toppings;
  onAdd: (family: { productId: string; half: string | null; extras: DraftExtra[]; name: string }) => void;
  onClose: () => void;
}) {
  const pizzas = useMemo(
    () =>
      categories
        .filter(isPizzaSection)
        .flatMap((c) => c.products)
        .filter((p) => p.variants.length === 0),
    [categories],
  );
  const [halves, setHalves] = useState<Half[]>([]);
  const [picking, setPicking] = useState(true);
  const [query, setQuery] = useState("");
  const q = query.trim().toLowerCase();
  const shown = pizzas.filter(
    (p) =>
      !halves.some((h) => h.product.id === p.id) &&
      (!q || p.name.toLowerCase().includes(q) || p.ingredients.some((i) => i.toLowerCase().includes(q))),
  );
  const two = halves.length === 2;
  const extrasCents = halves.reduce(
    (t, h) => t + h.extras.reduce((s, e) => s + e.priceCents * e.quantity, 0),
    0,
  );
  const total = halves.length
    ? pizzaPriceCents(halves[0]!.product.priceCents, halves[1]?.product.priceCents ?? null, true) +
      extrasCents
    : 0;
  const missing = halves.flatMap((h) =>
    h.product.options
      .filter(
        (g) =>
          g.minSelect > 0 &&
          !g.options.some((o) => h.extras.some((e) => e.name.toLowerCase() === o.name.toLowerCase())),
      )
      .map((g) => `${h.product.name}: ${g.name.toLowerCase()}`),
  );

  const pick = (product: StaffMenuProductDTO) => {
    haptics.select();
    setHalves((h) => [...h, { product, extras: [] }].slice(0, 2));
    setPicking(false);
    setQuery("");
  };
  const remove = (index: number) => {
    setHalves((h) => h.filter((_, i) => i !== index));
    if (halves.length === 1) setPicking(true);
  };
  const confirm = () => {
    const [a, b] = halves;
    if (!a) return;
    if (missing.length) return toast.error(`Scegli ${missing[0]}.`);
    // On two halves each addition says which half it goes on; a choice ("rossa") stays as it is.
    const extras = halves.flatMap((h) =>
      h.extras.map((e) =>
        b && !isChoice(h.product, e.name) ? { ...e, name: onHalf(e.name, h.product.name) } : e,
      ),
    );
    onAdd({
      productId: a.product.id,
      half: b?.product.id ?? null,
      extras,
      name: b ? `${a.product.name} & ${b.product.name}` : a.product.name,
    });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      title="Pizza familiare"
      description={
        halves.length
          ? `${formatEuro(total)} · ${two ? "le due metà" : "due volte la pizza"} + ${formatEuro(FAMILY_SURCHARGE_CENTS)}${extrasCents ? `, aggiunte +${formatEuro(extrasCents)}` : ""}`
          : "Scegli la pizza: una sola, oppure due per farla metà e metà."
      }
      size="md"
      footer={
        <div className="flex w-full items-center gap-2">
          <Button variant="secondary" onClick={onClose}>
            Annulla
          </Button>
          <Button variant="dark" className="ml-auto" disabled={!halves.length} onClick={confirm}>
            {halves.length ? `Aggiungi · ${formatEuro(total)}` : "Scegli la pizza"}
          </Button>
        </div>
      }
    >
      <div className="space-y-5 px-5 pb-4 sm:px-6">
        {halves.map((h, i) => (
          <section
            key={h.product.id}
            aria-label={two ? `Metà ${h.product.name}` : h.product.name}
            className="space-y-3 rounded-xl bg-surface p-4 ring-1 ring-line"
          >
            <div className="flex items-center gap-2">
              <p className="min-w-0 flex-1 text-body font-bold">
                <span className="text-fg-muted">{two ? `Metà ${i + 1} · ` : "Tutta "}</span>
                {h.product.name}
              </p>
              <span className="text-body-sm text-fg-muted tabular-nums">
                {formatEuro(h.product.priceCents)}
              </span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => remove(i)}
                aria-label={`Togli ${h.product.name}`}
              >
                <X className="size-4" /> Togli
              </Button>
            </div>
            <HalfExtras
              product={h.product}
              extras={h.extras}
              toppings={toppings}
              onChange={(extras) => setHalves((all) => all.map((x, j) => (j === i ? { ...x, extras } : x)))}
            />
          </section>
        ))}

        {picking || !halves.length ? (
          <div className="space-y-2">
            <p className="text-body-sm font-semibold">
              {halves.length ? "L'altra metà" : "Che pizza?"}{" "}
              <span className="font-normal text-fg-muted">
                · {halves.length ? "metà e metà" : "una, poi se vuoi la seconda per metà e metà"}
              </span>
            </p>
            <Input
              type="search"
              aria-label="Cerca la pizza della familiare"
              placeholder="Cerca la pizza…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              autoComplete="off"
            />
            <ul className="max-h-72 divide-y divide-line overflow-y-auto rounded-xl bg-surface ring-1 ring-line">
              {shown.map((p) => (
                <li key={p.id}>
                  <button
                    type="button"
                    disabled={!p.isAvailable}
                    onClick={() => pick(p)}
                    className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left text-body-sm hover:bg-surface-2 disabled:opacity-50"
                  >
                    <span className="min-w-0">
                      <span className="block font-semibold">
                        {p.name}
                        {!p.isAvailable ? " · esaurita" : ""}
                      </span>
                      {p.ingredients.length ? (
                        <span className="block truncate text-caption text-fg-muted">
                          {p.ingredients.join(", ")}
                        </span>
                      ) : null}
                    </span>
                    <span className="shrink-0 text-fg-muted tabular-nums">{formatEuro(p.priceCents)}</span>
                  </button>
                </li>
              ))}
              {shown.length === 0 ? (
                <li className="px-4 py-3 text-body-sm text-fg-muted">Nessuna pizza con questo nome.</li>
              ) : null}
            </ul>
            {halves.length ? (
              <Button size="sm" variant="ghost" onClick={() => setPicking(false)}>
                Annulla, intera
              </Button>
            ) : null}
          </div>
        ) : !two ? (
          <Button variant="secondary" onClick={() => setPicking(true)}>
            <Plus className="size-4" /> Metà e metà: scegli l&apos;altra pizza
          </Button>
        ) : null}
      </div>
    </Dialog>
  );
}

/** The additions on one pizza (or half): its choice if it has one, the toppings, anything else. */
function HalfExtras({
  product,
  extras,
  toppings,
  onChange,
}: {
  product: StaffMenuProductDTO;
  extras: DraftExtra[];
  toppings: Toppings;
  onChange: (extras: DraftExtra[]) => void;
}) {
  const [name, setName] = useState("");
  const [price, setPrice] = useState(euroInput(DEFAULT_EXTRA_CENTS));
  const has = (n: string) => extras.some((e) => e.name.toLowerCase() === n.toLowerCase());
  const required = product.options.filter((g) => g.minSelect > 0);
  const additions = extras.filter((e) => !isChoice(product, e.name));
  const known = new Set(toppings.map((t) => t.name.toLowerCase()));
  const typed = additions.filter((e) => !known.has(e.name.toLowerCase()));

  const toggle = (n: string, priceCents: number) => {
    if (has(n)) return onChange(extras.filter((e) => e.name.toLowerCase() !== n.toLowerCase()));
    if (additions.length >= MAX_PER_HALF)
      return toast.error(`Al massimo ${MAX_PER_HALF} aggiunte per pizza.`);
    haptics.tap();
    onChange([...extras, { name: n, priceCents, quantity: 1 }]);
  };

  return (
    <div className="space-y-3">
      {required.map((g) => (
        <div key={g.id}>
          <p className="mb-2 text-caption font-semibold">
            {g.name} <span className="font-normal text-fg-muted">· scegline uno</span>
          </p>
          <div className="flex flex-wrap gap-2">
            {g.options.map((o) => (
              <Chip
                tone="ink"
                key={o.id}
                selected={has(o.name)}
                disabled={!o.isAvailable && !has(o.name)}
                onClick={() => {
                  const names = new Set(g.options.map((x) => x.name.toLowerCase()));
                  haptics.select();
                  onChange([
                    ...extras.filter((e) => !names.has(e.name.toLowerCase())),
                    { name: o.name, priceCents: o.priceCents, quantity: 1 },
                  ]);
                }}
              >
                {o.name}
                {o.priceCents ? (
                  <span className="text-caption font-normal opacity-80">+{formatEuro(o.priceCents)}</span>
                ) : null}
              </Chip>
            ))}
          </div>
        </div>
      ))}

      <div>
        <p className="mb-2 text-caption font-semibold">
          Aggiunte <span className="font-normal text-fg-muted">· se ci sono</span>
        </p>
        <div className="flex flex-wrap gap-2">
          {toppings.map((t) => {
            const on = has(t.name);
            // The pizza's own option of that name first (a schiacciata's ripieni at their price).
            const own = ownPriceOf(product, t.name) ?? t.priceCents;
            // Chosen, it shows what it costs on this pizza (a topping never priced takes the box's).
            const cents = on
              ? extras.find((e) => e.name.toLowerCase() === t.name.toLowerCase())!.priceCents
              : own;
            return (
              <Chip
                tone="ink"
                key={t.name}
                selected={on}
                onClick={() => toggle(t.name, own ?? parseEuro(price) ?? DEFAULT_EXTRA_CENTS)}
              >
                {on ? null : <Plus className="size-3.5" />}
                {t.name}
                {cents ? (
                  <span className="text-caption font-normal opacity-80">+{formatEuro(cents)}</span>
                ) : null}
              </Chip>
            );
          })}
          {typed.map((e) => (
            <Chip
              tone="ink"
              key={e.name}
              selected
              onClick={() => toggle(e.name, e.priceCents)}
              aria-label={`Togli ${e.name}`}
            >
              {e.name}
              <span className="text-caption font-normal opacity-80">+{formatEuro(e.priceCents)}</span>
              <X className="size-3.5" />
            </Chip>
          ))}
        </div>
      </div>

      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const cents = parseEuro(price);
          if (!name.trim()) return;
          if (cents === null) return toast.error("Prezzo non valido: es. 1,50");
          if (!has(name.trim())) toggle(name.trim(), ownPriceOf(product, name) ?? cents);
          setName("");
        }}
      >
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Altro: es. Nduja"
          maxLength={40}
          className="min-w-0 flex-1"
          aria-label={`Altra aggiunta su ${product.name}`}
        />
        <Input
          value={price}
          onChange={(e) => setPrice(e.target.value)}
          inputMode="decimal"
          className="w-20 text-right tabular-nums"
          aria-label={`Prezzo dell'aggiunta su ${product.name}`}
        />
        <Button
          type="submit"
          variant="secondary"
          size="icon"
          aria-label={`Aggiungi su ${product.name}`}
          disabled={!name.trim()}
        >
          <Plus className="size-5" />
        </Button>
      </form>
    </div>
  );
}
