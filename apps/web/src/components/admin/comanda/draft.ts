import { isMealSection, onHalfName, pizzaName, pizzaPriceCents, withChoice } from "@lepalme/domain";
import type { StaffMenuDTO, StaffMenuProductDTO } from "@lepalme/types";

/**
 * The comanda being taken on the phone: plain data, kept in the browser until it is sent, so a
 * reload or a locked screen does not lose it.
 */

export interface DraftExtra {
  name: string;
  priceCents: number;
  quantity: number;
}

export interface DraftLine {
  key: string;
  /** Null: a line written by hand ("Scrivi qui"), something not on the menu. */
  productId: string | null;
  variantId: string | null;
  quantity: number;
  /** Ingredients left out. */
  removed: string[];
  /** Ingredients added or doubled, with their price. */
  extras: DraftExtra[];
  notes: string;
  /**
   * Price of one before the extras, typed by the waiter: null = the menu's. A line written by hand
   * always has it. (Optional: comande saved before it existed.)
   */
  priceCents?: number | null;
  /** Line written by hand: what it is. */
  name?: string;
  /** Line written by hand: the menu section it goes with (printers, heading); null = the till only. */
  categoryId?: string | null;
  /** "È come antipasto?" yes: it prints with the antipasti. */
  asStarter?: boolean;
  /** Pizza half and half: the other half. */
  half?: string | null;
  /** Pizza "familiare". */
  family?: boolean;
}

export interface Draft {
  mode: "TABLE" | "TAKEAWAY";
  roomId: string | null;
  tableId: string | null;
  /** Takeaway: added to this open takeaway (null = a new one). */
  tabId: string | null;
  covers: number;
  /**
   * The waiter changed the guests. Until then a table already open keeps its own number (another
   * waiter may have changed it in the meantime).
   */
  coversTouched: boolean;
  customerName: string;
  customerPhone: string;
  /** "HH:MM", empty = as soon as it is ready. */
  pickupTime: string;
  notes: string;
  lines: DraftLine[];
  /**
   * "Cambia" from Conti aperti: this comanda takes the place of these lines of the bill (Margherita
   * → Diavola). Kept only while the comanda goes to that bill.
   */
  change: DraftChange | null;
  /**
   * One per comanda, given at the first change: sending it twice (double tap, retry after a lost
   * answer) creates one order.
   */
  idempotencyKey: string;
}

export interface DraftChange {
  tabId: string;
  /** The table of the bill (null: a takeaway). */
  tableId: string | null;
  /** Where it is, for the banner ("Sala 1 · Tavolo 4"). */
  label: string;
  /** `cents`: what they cost on the bill (they leave it when the change is sent). */
  lines: { itemId: string; quantity: number; name: string; cents: number }[];
}

/** Handed from Conti aperti to Nuova comanda when "Cambia" opens it. */
export const CHANGE_HANDOFF_KEY = "lepalme:cambia";

/** The change still applies: the comanda goes to the bill it was asked from. */
export function changeApplies(
  draft: Pick<Draft, "mode" | "tableId" | "tabId">,
  change: DraftChange,
): boolean {
  return change.tableId
    ? draft.mode === "TABLE" && draft.tableId === change.tableId
    : draft.mode === "TAKEAWAY" && draft.tabId === change.tabId;
}

function readChange(value: unknown): DraftChange | null {
  const c = value as DraftChange | null;
  if (!c || typeof c !== "object" || typeof c.tabId !== "string" || !Array.isArray(c.lines)) return null;
  const lines = c.lines
    .filter(
      (l) =>
        l &&
        typeof l.itemId === "string" &&
        typeof l.name === "string" &&
        Number.isInteger(l.quantity) &&
        l.quantity > 0,
    )
    .map((l) => ({ ...l, cents: Number.isInteger(l.cents) ? l.cents : 0 }));
  return lines.length
    ? {
        tabId: c.tabId,
        tableId: typeof c.tableId === "string" ? c.tableId : null,
        label: String(c.label ?? ""),
        lines,
      }
    : null;
}

/** "Cambia" in progress, as Conti aperti hands it over (null when there is none or it is broken). */
export function parseChange(raw: string | null): DraftChange | null {
  if (!raw) return null;
  try {
    return readChange(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** Price of an added ingredient until the waiter changes it. */
export const DEFAULT_EXTRA_CENTS = 100;
export const MAX_QUANTITY = 99;

const newKey = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;

export function emptyDraft(menu: StaffMenuDTO, keep?: Pick<Draft, "mode" | "roomId">): Draft {
  return {
    mode: keep?.mode ?? "TABLE",
    roomId: keep?.roomId ?? menu.rooms[0]?.id ?? null,
    tableId: null,
    tabId: null,
    covers: 0,
    coversTouched: false,
    customerName: "",
    customerPhone: "",
    pickupTime: "",
    notes: "",
    lines: [],
    change: null,
    idempotencyKey: "",
  };
}

export function withKey(draft: Draft): Draft {
  return draft.idempotencyKey ? draft : { ...draft, idempotencyKey: `cmd_${newKey()}` };
}

/** A heading of the printed comanda ("PIZZE"): where a line written by hand can go. */
export interface Section {
  label: string;
  /** The first menu section with this heading: the line goes with it. */
  categoryId: string;
  categoryIds: string[];
}

/** "APERITIVI E COCKTAIL" → "Aperitivi e cocktail"; a name already in mixed case stays. */
function readable(heading: string): string {
  const text = heading.trim();
  if (text !== text.toUpperCase()) return text;
  const lower = text.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

/** The menu's headings in menu order, each once. */
export function sectionsOf(menu: StaffMenuDTO): Section[] {
  const byHeading = new Map<string, Section>();
  for (const c of menu.categories) {
    const heading = (c.ticketSection ?? c.name).trim();
    const key = heading.toUpperCase();
    const section = byHeading.get(key);
    if (section) section.categoryIds.push(c.id);
    else byHeading.set(key, { label: readable(heading), categoryId: c.id, categoryIds: [c.id] });
  }
  return [...byHeading.values()];
}

export type ProductIndex = Map<string, StaffMenuProductDTO>;

export function indexProducts(menu: StaffMenuDTO): ProductIndex {
  return new Map(menu.categories.flatMap((c) => c.products.map((p) => [p.id, p] as const)));
}

/**
 * What an addition costs on this dish when it is one of its own options (the schiacciata's
 * "Ripieni": Salsiccia € 2), before the price the toppings of every pizza have. Null: not one.
 */
export function ownPriceOf(product: StaffMenuProductDTO | undefined, name: string): number | null {
  const n = name.trim().toLowerCase();
  for (const g of product?.options ?? []) {
    if (g.bar) continue;
    const o = g.options.find((x) => x.name.trim().toLowerCase() === n);
    if (o) return o.priceCents;
  }
  return null;
}

export function productOf(products: ProductIndex, line: Pick<DraftLine, "productId">) {
  return line.productId ? products.get(line.productId) : undefined;
}

export function variantOf(product: StaffMenuProductDTO, variantId: string | null) {
  return product.variants.find((v) => v.id === variantId) ?? null;
}

/** Price of one before the extras: the one typed by the waiter, else the menu's. */
export function baseCents(
  line: DraftLine,
  product: StaffMenuProductDTO | undefined,
  products?: ProductIndex,
): number {
  if (line.priceCents != null) return line.priceCents;
  return menuCents(line, product, products) ?? 0;
}

/**
 * The menu's price of one (size included), before any correction: half and half costs the dearer
 * half, a familiare both halves plus the surcharge (`products` finds the other half).
 */
export function menuCents(
  line: DraftLine,
  product: StaffMenuProductDTO | undefined,
  products?: ProductIndex,
): number | null {
  if (!product) return null;
  const main = variantOf(product, line.variantId)?.priceCents ?? product.priceCents;
  const half = line.half ? products?.get(line.half) : undefined;
  return pizzaPriceCents(main, half ? half.priceCents : null, !!line.family);
}

export function unitCents(
  line: DraftLine,
  product: StaffMenuProductDTO | undefined,
  products?: ProductIndex,
): number {
  if (!product && line.productId) return 0;
  return baseCents(line, product, products) + line.extras.reduce((s, e) => s + e.priceCents * e.quantity, 0);
}

/** What the line is called on the comanda: "Margherita / Capricciosa" for half and half. */
export function lineName(
  line: DraftLine,
  product: StaffMenuProductDTO | undefined,
  products?: ProductIndex,
): string {
  if (!product) return line.name ?? "";
  const half = line.half ? products?.get(line.half) : undefined;
  return pizzaName(product.name, half?.name ?? null);
}

/**
 * The line as the comanda shows it, the way the ticket prints it: the choice in the name
 * ("Cuddiruni rosso") and the extras still to list after it.
 */
export function shownLine(
  line: DraftLine,
  product: StaffMenuProductDTO | undefined,
  products?: ProductIndex,
): { name: string; extras: DraftExtra[] } {
  const shown = withChoice(
    lineName(line, product, products),
    line.extras.map((e) => ({ ...e, unitPriceCents: e.priceCents })),
  );
  return {
    name: shown.name,
    extras: shown.modifiers.map(({ name, priceCents, quantity }) => ({ name, priceCents, quantity })),
  };
}

/** How it is made, besides its ingredients: "Familiare · metà e metà · come antipasto". */
export function lineKind(line: DraftLine): string | null {
  const parts = [
    line.family ? "Familiare" : null,
    line.half ? "metà e metà" : null,
    line.asStarter ? "come antipasto" : null,
  ];
  const shown = parts.filter(Boolean);
  return shown.length ? shown.join(" · ") : null;
}

export function isPlain(line: DraftLine): boolean {
  return (
    line.removed.length === 0 &&
    line.extras.length === 0 &&
    !line.notes.trim() &&
    line.priceCents == null &&
    !line.asStarter &&
    !line.half &&
    !line.family
  );
}

/**
 * The menu at the prices that apply: drinks cost "servito" only at a table with a pizza or a panino;
 * otherwise (takeaway, drinks and antipasti only) the lower price of each product and format
 * (empty = the same).
 */
export function menuFor(menu: StaffMenuDTO, served: boolean): StaffMenuDTO {
  if (served) return menu;
  const cheaper = menu.categories.some((c) =>
    c.products.some(
      (p) => p.takeawayPriceCents !== null || p.variants.some((v) => v.takeawayPriceCents !== null),
    ),
  );
  if (!cheaper) return menu;
  return {
    ...menu,
    categories: menu.categories.map((c) => ({
      ...c,
      products: c.products.map((p) => {
        const variants = p.variants.map((v) => ({ ...v, priceCents: v.takeawayPriceCents ?? v.priceCents }));
        return {
          ...p,
          priceCents: variants[0]?.priceCents ?? p.takeawayPriceCents ?? p.priceCents,
          variants,
        };
      }),
    })),
  };
}

/** The comanda has a pizza, a panino or a hamburger: at a table the drinks then cost "servito". */
export function hasMeal(draft: Pick<Draft, "lines">, menu: StaffMenuDTO): boolean {
  const meals = menu.categories.filter(isMealSection);
  const sections = new Set(meals.map((c) => c.id));
  const dishes = new Set(meals.flatMap((c) => c.products.map((p) => p.id)));
  return draft.lines.some((l) =>
    l.productId ? dishes.has(l.productId) : !!l.categoryId && sections.has(l.categoryId),
  );
}

/** The pizzas of the menu (their section prints as PIZZE): they can be half and half or familiare. */
export function isPizzaSection(category: { name: string; ticketSection: string | null }): boolean {
  return /pizz/i.test(category.ticketSection ?? category.name);
}

/** Bibite, birre, aperitivi, cocktail, alcool: what is added to a drink ("+ limone") is free. */
export function isDrinkSection(category: { name: string; ticketSection: string | null }): boolean {
  return /bibit|birr|\bvin[io]\b|aperitiv|cocktail|alcool|alcol|amar[oi]\b|liquor|caff|bevand|drink/i.test(
    `${category.ticketSection ?? ""} ${category.name}`,
  );
}

/** One more of a dish: the same plain line grows, otherwise a new line. Returns the line's key. */
export function addProduct(
  draft: Draft,
  product: StaffMenuProductDTO,
  variantId: string | null,
): { draft: Draft; key: string } {
  const same = draft.lines.find(
    (l) => l.productId === product.id && l.variantId === variantId && isPlain(l) && l.quantity < MAX_QUANTITY,
  );
  if (same)
    return {
      draft: {
        ...draft,
        lines: draft.lines.map((l) => (l.key === same.key ? { ...l, quantity: l.quantity + 1 } : l)),
      },
      key: same.key,
    };
  const line: DraftLine = {
    key: newKey(),
    productId: product.id,
    variantId,
    quantity: 1,
    removed: [],
    extras: [],
    notes: "",
  };
  return { draft: { ...draft, lines: [...draft.lines, line] }, key: line.key };
}

/** "Scrivi qui": something not on the menu, written by hand. Returns the line's key. */
export function addFreeLine(
  draft: Draft,
  free: { name: string; priceCents: number; quantity: number; categoryId: string | null; notes?: string },
): { draft: Draft; key: string } {
  const line: DraftLine = {
    key: newKey(),
    productId: null,
    variantId: null,
    quantity: Math.min(MAX_QUANTITY, Math.max(1, free.quantity)),
    removed: [],
    extras: [],
    notes: free.notes ?? "",
    priceCents: free.priceCents,
    name: free.name.trim(),
    categoryId: free.categoryId,
  };
  return { draft: { ...draft, lines: [...draft.lines, line] }, key: line.key };
}

/** An addition on one half of a familiare: "Patatine · metà Margherita" (at most 60 characters). */
export const onHalf = onHalfName;

/**
 * "Pizza familiare": one pizza, or two halves, with their additions (those of each half already
 * say which half). Priced as the halves (or the pizza twice) plus the surcharge. Returns the key.
 */
export function addFamily(
  draft: Draft,
  family: { productId: string; half: string | null; extras: DraftExtra[] },
): { draft: Draft; key: string } {
  const line: DraftLine = {
    key: newKey(),
    productId: family.productId,
    variantId: null,
    quantity: 1,
    removed: [],
    extras: family.extras.slice(0, 15),
    notes: "",
    half: family.half && family.half !== family.productId ? family.half : null,
    family: true,
  };
  return { draft: { ...draft, lines: [...draft.lines, line] }, key: line.key };
}

/**
 * Lines read from a comanda written as a message ("Scrivi la comanda"): a plain dish already in the
 * comanda grows by as many, as it does from the menu; the others go below.
 */
export function addLines(draft: Draft, lines: Omit<DraftLine, "key">[]): Draft {
  let next = draft;
  for (const line of lines) {
    const plain = isPlain({ ...line, key: "" });
    const same = plain
      ? next.lines.find(
          (l) =>
            l.productId === line.productId &&
            l.variantId === line.variantId &&
            isPlain(l) &&
            l.quantity + line.quantity <= MAX_QUANTITY,
        )
      : undefined;
    next = same
      ? {
          ...next,
          lines: next.lines.map((l) =>
            l.key === same.key ? { ...l, quantity: l.quantity + line.quantity } : l,
          ),
        }
      : { ...next, lines: [...next.lines, { ...line, key: newKey() }] };
  }
  return next;
}

export function duplicateLine(draft: Draft, key: string): Draft {
  const index = draft.lines.findIndex((l) => l.key === key);
  if (index < 0) return draft;
  const copy = { ...draft.lines[index]!, key: newKey(), quantity: 1 };
  return { ...draft, lines: [...draft.lines.slice(0, index + 1), copy, ...draft.lines.slice(index + 1)] };
}

/** The latest line of a dish in the comanda: the one "Modifica" on its menu row opens. */
export function lastLineOf(draft: Pick<Draft, "lines">, productId: string): DraftLine | null {
  for (let i = draft.lines.length - 1; i >= 0; i--)
    if (draft.lines[i]!.productId === productId && !draft.lines[i]!.family) return draft.lines[i]!;
  return null;
}

/**
 * "Elimina" on a menu row: one of that dish less, the latest added (its line shrinks or goes). A
 * "Pizza familiare" made of that pizza is not it: it has its own row.
 */
export function dropOne(draft: Draft, productId: string): Draft {
  const last = lastLineOf(draft, productId);
  if (!last) return draft;
  return {
    ...draft,
    lines:
      last.quantity > 1
        ? draft.lines.map((l) => (l.key === last.key ? { ...l, quantity: l.quantity - 1 } : l))
        : draft.lines.filter((l) => l.key !== last.key),
  };
}

/** "1,50" / "1.5" / "2" → cents; null when it is not an amount. */
export function parseEuro(text: string): number | null {
  const clean = text.trim().replace("€", "").replace(",", ".").trim();
  if (!clean) return 0;
  if (!/^\d{1,3}(\.\d{0,2})?$/.test(clean)) return null;
  return Math.round(Number(clean) * 100);
}

export function euroInput(cents: number): string {
  return (cents / 100).toFixed(2).replace(".", ",");
}

/** "21:30" today (tomorrow when that time has already passed by more than an hour) as ISO. */
export function pickupIso(hhmm: string, now = new Date()): string | null {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm);
  if (!m) return null;
  const at = new Date(now);
  at.setHours(Number(m[1]), Number(m[2]), 0, 0);
  if (at.getTime() < now.getTime() - 60 * 60_000) at.setDate(at.getDate() + 1);
  return at.toISOString();
}

/**
 * What this comanda costs. `chargedCovers`: guests already paid for on the table's first comanda
 * (an addition charges only the difference).
 */
export function totals(draft: Draft, products: ProductIndex, coverChargeCents: number, chargedCovers = 0) {
  const itemsCents = draft.lines.reduce(
    (s, l) => s + unitCents(l, productOf(products, l), products) * l.quantity,
    0,
  );
  const coversCents = draft.mode === "TABLE" ? (draft.covers - chargedCovers) * coverChargeCents : 0;
  const count = draft.lines.reduce((n, l) => n + l.quantity, 0);
  return { itemsCents, coversCents, totalCents: itemsCents + coversCents, count };
}

/* The comanda is kept in the browser (localStorage) until it is sent: a reload or a locked phone does
   not lose it. Read through useSyncExternalStore, like the kitchen board's preferences. */

const STORAGE_KEY = "lepalme:comanda";
const listeners = new Set<() => void>();
/** Fallback when the browser refuses storage (private mode, full). */
let memory: string | null = null;

export function subscribeDraft(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function readDraftRaw(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY) ?? memory;
  } catch {
    return memory;
  }
}

export function writeDraft(draft: Draft): void {
  memory = JSON.stringify(draft);
  try {
    localStorage.setItem(STORAGE_KEY, memory);
  } catch {
    // Kept in memory only.
  }
  for (const listener of listeners) listener();
}

let cache: { raw: string | null; menu: StaffMenuDTO; draft: Draft } | null = null;

/** The saved comanda checked against the current menu (same object while nothing changes). */
export function draftFrom(raw: string | null, menu: StaffMenuDTO): Draft {
  if (cache && cache.raw === raw && cache.menu === menu) return cache.draft;
  const draft = parseDraft(raw, menu) ?? emptyDraft(menu);
  cache = { raw, menu, draft };
  return draft;
}

function parseDraft(raw: string | null, menu: StaffMenuDTO): Draft | null {
  if (!raw) return null;
  try {
    const saved = JSON.parse(raw) as Draft;
    if (!saved || !Array.isArray(saved.lines) || typeof saved.idempotencyKey !== "string") return null;
    const products = indexProducts(menu);
    const categories = new Set(menu.categories.map((c) => c.id));
    const tables = new Set(menu.rooms.flatMap((r) => r.tables.map((t) => t.id)));
    const tableId = saved.tableId && tables.has(saved.tableId) ? saved.tableId : null;
    const change = readChange(saved.change);
    return {
      ...emptyDraft(menu),
      ...saved,
      roomId: menu.rooms.some((r) => r.id === saved.roomId) ? saved.roomId : (menu.rooms[0]?.id ?? null),
      tableId,
      // Another table or takeaway chosen in the meantime: no longer a change, a comanda of its own.
      change:
        change && changeApplies({ mode: saved.mode, tableId, tabId: saved.tabId ?? null }, change)
          ? change
          : null,
      // Dishes removed from the menu in the meantime are dropped; lines written by hand stay (a
      // section gone from the menu leaves them to the till).
      lines: saved.lines.flatMap((l): DraftLine[] => {
        // The other half gone from the menu: a whole pizza again.
        if (l.productId)
          return products.has(l.productId)
            ? [{ ...l, half: l.half && products.has(l.half) ? l.half : null }]
            : [];
        if (!l.name?.trim() || typeof l.priceCents !== "number") return [];
        return [{ ...l, categoryId: l.categoryId && categories.has(l.categoryId) ? l.categoryId : null }];
      }),
    };
  } catch {
    return null;
  }
}
