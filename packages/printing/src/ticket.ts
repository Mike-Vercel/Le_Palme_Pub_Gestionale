import { type Block, GLUE, type RowCell, type TextSize, type TicketDocument } from "./document";

/**
 * Ticket contents: what the kitchen (or the till) needs to prepare and hand over an order.
 * Pure functions over plain data, so the same ticket prints on any printer and is testable.
 */

export interface TicketModifier {
  name: string;
  quantity: number;
  unitPriceCents: number;
  /** An ingredient left out ("senza cipolla"): printed as "(- CIPOLLA)", never "SENZA". */
  removed?: boolean;
}

export interface TicketItem {
  quantity: number;
  name: string;
  /** Kitchen/POS code, if the dish has one. */
  code: string | null;
  /** Size/variant, or the contents of a combo. */
  variant: string | null;
  modifiers: TicketModifier[];
  notes: string | null;
  /** Price of one, extras included (lineTotalCents = unitPriceCents × quantity). */
  unitPriceCents: number;
  lineTotalCents: number;
  categoryId: string | null;
  /**
   * Heading the dish prints under ("ANTIPASTI", "PIZZE") and its place on the ticket (menu order).
   * Without it the items print as one list.
   */
  section?: { name: string; position: number } | null;
  /** On a comanda corrected by a "Cambia": the dish put in place of another, marked "NUOVO". */
  isNew?: boolean;
  /**
   * Pizza of two halves, one under the other, each with its choice and what goes on and off it
   * ("1/2 Capricciosa (- OLIVE)"). `modifiers` are then the ones on the whole pizza.
   */
  halves?: { name: string; modifiers: TicketModifier[] }[] | null;
  /** Pizza "familiare": the halves follow "FAMILIARE ->". */
  family?: boolean;
}

export interface TicketOrder {
  number: string;
  fulfillment: "DELIVERY" | "PICKUP" | "DINE_IN";
  /** Taken by the staff (table or takeaway): paid at the till, no customer site details. */
  staff?: boolean;
  /** Table orders: "Sala 1 · Tavolo 5". */
  tableName?: string | null;
  /** Guests at the table (coperti). */
  covers?: number | null;
  /** Who took the order. */
  takenBy?: string | null;
  /** Place in its open table/takeaway: 1 = the first comanda, 2+ = an addition ("AGGIUNTA"). */
  sequence?: number | null;
  /** The whole table (or takeaway) so far, this comanda included, when it has more than one. */
  tabTotalCents?: number | null;
  placedAt: Date;
  confirmedAt: Date | null;
  /** When it must be ready (accepted + preparation time). */
  readyBy: Date | null;
  /** Scheduled by the customer for this time. */
  scheduledFor: Date | null;
  customerName: string;
  customerPhone: string | null;
  /** Delivery address, already formatted. */
  address: string | null;
  /** Staircase, floor, apartment, intercom. */
  addressDetails: string | null;
  riderNotes: string | null;
  kitchenNotes: string | null;
  items: TicketItem[];
  paymentMethod: "CASH_ON_DELIVERY" | "POS_ON_DELIVERY" | "ONLINE";
  /** Still to be collected on delivery/pickup (null when already paid). */
  toCollectCents: number | null;
  subtotalCents: number;
  discountCents: number;
  couponCode: string | null;
  deliveryFeeCents: number;
  serviceFeeCents: number;
  tipCents: number;
  totalCents: number;
}

export interface TicketContext {
  restaurantName: string;
  /** Printer / station name ("Cucina", "Bar"...). */
  station: string;
  /** Prices, totals and "non fiscal" footer (till copy). */
  showPrices: boolean;
  /** Only these categories (null = the whole order). */
  categoryIds: string[] | null;
  /**
   * Also these categories, but only when the order has a dish of `withCategoryIds` (the antipasti
   * at the pizzeria, only together with pizzas).
   */
  sides?: TicketSides | null;
  timeZone: string;
  printedAt: Date;
  /** Printed again on request. */
  reprint?: boolean;
  /**
   * "Cambia": the comanda takes the place of these lines of earlier comande (`from`), the ones this
   * station makes. Printed first, as "NON FARE PIÙ".
   * `kept`: what is left of those comande. With it the ticket prints the whole corrected order
   * ("ORDINE CORRETTO": what is left and this comanda's dishes, marked "NUOVO"), in place of the
   * comande `from`. Without it (tickets queued before) only this comanda's dishes, as "FAI INVECE".
   */
  replaced?: { from: string[]; items: TicketItem[]; kept?: TicketItem[] | null } | null;
  /**
   * "Ristampa" of several comande as one ticket ("unisci"): their numbers. The order printed is
   * `mergeTicketOrders` of them.
   */
  merged?: string[] | null;
}

export function euro(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  return `${sign}${(Math.abs(cents) / 100).toFixed(2).replace(".", ",")} €`;
}

/** "+393331234567" → "+39 333 123 4567" (Italian numbers); others unchanged. */
export function formatPhone(phone: string): string {
  const compact = phone.replace(/[\s.-]/g, "");
  const m = /^(\+39)?(3\d{2})(\d{3})(\d{3,4})$/.exec(compact);
  if (m) return [m[1], m[2], m[3], m[4]].filter(Boolean).join(" ");
  // Landlines: area codes have different lengths (06, 091, 0541…), only the country code is split.
  const landline = /^(\+39)(0\d{5,10})$/.exec(compact);
  if (landline) return `${landline[1]} ${landline[2]}`;
  return phone;
}

function time(d: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("it-IT", { hour: "2-digit", minute: "2-digit", timeZone }).format(d);
}

function dayAndTime(d: Date, timeZone: string): string {
  const day = new Intl.DateTimeFormat("it-IT", {
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    timeZone,
  }).format(d);
  return `${day} alle ${time(d, timeZone)}`;
}

function sameLocalDay(a: Date, b: Date, timeZone: string): boolean {
  const f = new Intl.DateTimeFormat("en-CA", { year: "numeric", month: "2-digit", day: "2-digit", timeZone });
  return f.format(a) === f.format(b);
}

const PAYMENT_LABEL: Record<TicketOrder["paymentMethod"], string> = {
  CASH_ON_DELIVERY: "CONTANTI",
  POS_ON_DELIVERY: "CARTA (POS)",
  ONLINE: "ONLINE",
};

export interface TicketSides {
  categoryIds: string[];
  withCategoryIds: string[];
}

/** The side categories apply: the order has a dish of one of the categories they go with. */
export function sidesApply(sides: TicketSides | null | undefined, present: Iterable<string | null>): boolean {
  if (!sides || sides.categoryIds.length === 0) return false;
  const here = new Set(present);
  return sides.withCategoryIds.some((c) => here.has(c));
}

/** Items this station prepares. */
export function itemsFor(
  order: TicketOrder,
  categoryIds: string[] | null,
  sides?: TicketSides | null,
): TicketItem[] {
  if (!categoryIds || categoryIds.length === 0) return order.items;
  const set = new Set(categoryIds);
  if (
    sidesApply(
      sides,
      order.items.map((i) => i.categoryId),
    )
  )
    for (const c of sides!.categoryIds) set.add(c);
  return order.items.filter((i) => i.categoryId !== null && set.has(i.categoryId));
}

/** "TAVOLO 5" / "ASPORTO" / "CONSEGNA": the first thing the kitchen reads. */
function where(order: Pick<TicketOrder, "fulfillment" | "tableName">): string {
  if (order.fulfillment === "DINE_IN") return (order.tableName ?? "TAVOLO").toUpperCase();
  return order.fulfillment === "DELIVERY" ? "CONSEGNA" : "ASPORTO";
}

function header(order: TicketOrder, ctx: TicketContext, title: string): Block[] {
  const blocks: Block[] = [];
  if (ctx.reprint) blocks.push({ kind: "text", text: "*** RISTAMPA ***", align: "center", bold: true });
  blocks.push(
    { kind: "text", text: title, align: "center", bold: true, size: "tall" },
    ...(ctx.merged?.length
      ? ([
          { kind: "text", text: "COMANDE UNITE", align: "center", bold: true, size: "big", invert: true },
          { kind: "text", text: numbers(ctx.merged), align: "center", bold: true, size: "tall" },
        ] satisfies Block[])
      : ([
          { kind: "text", text: `#${order.number}`, align: "center", bold: true, size: "big", invert: true },
        ] satisfies Block[])),
    { kind: "feed", lines: 1 },
    { kind: "text", text: where(order), align: "center", bold: true, size: "big" },
  );
  const people = [
    order.covers ? `Coperti: ${order.covers}` : null,
    order.takenBy ? `Cameriere: ${order.takenBy}` : null,
  ].filter(Boolean);
  if (people.length) blocks.push({ kind: "text", text: people.join(" · "), align: "center", bold: true });
  if (ctx.replaced?.items.length)
    blocks.push({ kind: "text", text: "CAMBIO", align: "center", bold: true, size: "big", invert: true });
  else if (order.sequence && order.sequence > 1)
    blocks.push({
      kind: "text",
      text: `AGGIUNTA · ${order.sequence}ª comanda`,
      align: "center",
      bold: true,
      size: "tall",
      invert: true,
    });
  return blocks;
}

function timing(order: TicketOrder, ctx: TicketContext): Block[] {
  const tz = ctx.timeZone;
  const blocks: Block[] = [];
  const parts = [`Ricevuto ${time(order.placedAt, tz)}`];
  if (order.confirmedAt) parts.push(`accettato ${time(order.confirmedAt, tz)}`);
  blocks.push({ kind: "text", text: parts.join(" · "), align: "center" });
  if (order.scheduledFor) {
    const when = sameLocalDay(order.scheduledFor, ctx.printedAt, tz)
      ? `alle ${time(order.scheduledFor, tz)}`
      : dayAndTime(order.scheduledFor, tz);
    const verb = order.fulfillment === "DELIVERY" ? "CONSEGNA" : "RITIRO";
    blocks.push({
      kind: "text",
      // Takeaway taken at the pub: the time the customer comes back for it.
      text: order.staff ? `${verb} ${when}`.toUpperCase() : `PROGRAMMATO: ${verb} ${when}`,
      align: "center",
      bold: true,
      size: "tall",
      ...(order.staff ? { invert: true } : {}),
    });
  }
  if (order.readyBy) {
    blocks.push({
      kind: "text",
      text: `PRONTO ALLE ${time(order.readyBy, tz)}`,
      align: "center",
      bold: true,
      size: "tall",
    });
  }
  return blocks;
}

function customer(order: TicketOrder): Block[] {
  // At the table the table is the customer: already in the header.
  if (order.fulfillment === "DINE_IN") return [];
  const blocks: Block[] = [{ kind: "rule", char: "=" }];
  // A takeaway taken without a name: "ASPORTO" in the header is enough.
  if (order.customerName.trim())
    blocks.push({ kind: "text", text: order.customerName, bold: true, size: "tall" });
  if (order.customerPhone)
    blocks.push({ kind: "text", text: `Tel. ${formatPhone(order.customerPhone)}`, bold: true });
  if (order.fulfillment === "DELIVERY" && order.address) {
    blocks.push({ kind: "text", text: order.address, hang: 2 });
    if (order.addressDetails) blocks.push({ kind: "text", text: order.addressDetails, hang: 2 });
  }
  if (order.fulfillment === "DELIVERY" && order.riderNotes)
    blocks.push({ kind: "text", text: `Note per il rider: ${order.riderNotes}`, hang: 2 });
  return blocks;
}

/** "9,90": prices in the item table (the header says they are in euro). */
function amount(cents: number): string {
  return (cents / 100).toFixed(2).replace(".", ",");
}

/** "CODE - Name", the way the restaurant's till (CWA) prints its dishes. */
export function itemLabel(item: Pick<TicketItem, "code" | "name">): string {
  return item.code ? `${item.code} - ${item.name}` : item.name;
}

export interface TicketSection {
  /** Null when no dish has a section: one plain list. */
  name: string | null;
  items: TicketItem[];
}

/**
 * The dishes grouped under their headings, in menu order (antipasti, then pizzas, then drinks...),
 * whatever order the waiter took them in. Dishes without a section go last, under "ALTRO".
 */
export function ticketSections(items: TicketItem[]): TicketSection[] {
  if (!items.some((i) => i.section)) return [{ name: null, items }];
  const last = Number.MAX_SAFE_INTEGER;
  const groups = new Map<string, { position: number; items: TicketItem[] }>();
  for (const item of items) {
    const name = item.section?.name.trim().toUpperCase() || "ALTRO";
    const position = item.section?.position ?? last;
    const group = groups.get(name);
    if (group) {
      group.items.push(item);
      group.position = Math.min(group.position, position);
    } else groups.set(name, { position, items: [item] });
  }
  return [...groups.entries()]
    .sort(([, a], [, b]) => a.position - b.position)
    .map(([name, g]) => ({
      name,
      // Within a heading, the categories' own order (classic pizzas before the special ones).
      items: [...g.items].sort((a, b) => (a.section?.position ?? last) - (b.section?.position ?? last)),
    }));
}

/**
 * Items as a till receipt: quantity, unit price, code and name, line total. Without prices only
 * the quantity column is kept. Grouped under their section headings when the dishes have one.
 */
function itemBlocks(items: TicketItem[], showPrices: boolean): Block[] {
  const qty = (i: TicketItem) => `${i.quantity}x`;
  const qtyWidth = Math.max(3, ...items.map((i) => qty(i).length));
  const priceWidth = Math.max(6, ...items.map((i) => amount(i.unitPriceCents).length));
  const cells = (q: string, price: string): RowCell[] => [
    { text: q, width: qtyWidth },
    ...(showPrices ? [{ text: price, width: priceWidth, align: "right" as const }] : []),
  ];
  // Variants, extras and notes line up under the dish name.
  const indent = qtyWidth + 1 + (showPrices ? priceWidth + 1 : 0);
  // Read from a distance at the oven: double width and height where there are no prices; with the
  // price columns, double height only, so the columns stay aligned.
  const size: TextSize = showPrices ? "tall" : "big";

  const blocks: Block[] = [
    { kind: "rule" },
    {
      kind: "row",
      cells: cells("Qtà", "Prezzo"),
      text: "Descrizione",
      ...(showPrices ? { right: "Euro" } : {}),
    },
  ];
  for (const section of ticketSections(items)) {
    if (section.name) {
      const count = section.items.reduce((n, i) => n + i.quantity, 0);
      // Set apart, white on black: each station finds its part at a glance.
      blocks.push(
        { kind: "feed", lines: 1 },
        { kind: "text", text: `${section.name} (${count})`, bold: true, size, invert: true },
      );
    }
    blocks.push(...sectionItems(section.items, cells, indent, showPrices, size));
  }
  return blocks;
}

function sectionItems(
  items: TicketItem[],
  cells: (q: string, price: string) => RowCell[],
  indent: number,
  showPrices: boolean,
  size: TextSize,
): Block[] {
  const qty = (i: TicketItem) => `${i.quantity}x`;
  const blocks: Block[] = [];
  /**
   * "(+ 3x Wurstel interi) (- MOZZARELLA IN METÀ PIZZA)": what goes on, then what is left out (never
   * "SENZA"), each sign kept with its first word. The price of an addition is already in the dish's.
   */
  const groups = (mods: TicketModifier[]) =>
    [
      mods
        .filter((m) => !m.removed)
        .map(
          (m) =>
            `+${GLUE}${m.quantity > 1 ? `${m.quantity}x${GLUE}` : ""}${m.name}` +
            // The price stays with what it is for.
            (showPrices && m.unitPriceCents > 0 ? `${GLUE}+${amount(m.unitPriceCents * m.quantity)}` : ""),
        ),
      mods.filter((m) => m.removed).map((m) => `-${GLUE}${m.name.toUpperCase()}`),
    ]
      .filter((group) => group.length)
      .map((group) => `(${group.join(", ")})`);
  const changes = (mods: TicketModifier[]) => groups(mods).join(" ");
  /** "1/2 Capricciosa (+ Carciofi) (- OLIVE)": never broken between "1/2" and the pizza. */
  const half = (h: NonNullable<TicketItem["halves"]>[number]) =>
    [`1/2${GLUE}${h.name}`, ...groups(h.modifiers)].join(" ");
  for (const item of items) {
    const halves = item.halves?.length === 2 ? item.halves : null;
    // "FAMILIARE -> 1/2 Capricciosa (- OLIVE)" with "1/2 Cuddiruni bianco (+ Carciofi)" under it.
    const lead = [item.code && `${item.code} -`, item.family && "FAMILIARE ->"].filter(Boolean).join(" ");
    blocks.push({
      kind: "row",
      cells: cells(qty(item), amount(item.unitPriceCents)),
      // "Capricciosa (+ 3x Wurstel interi) (- MOZZARELLA IN METÀ PIZZA)": on the dish's line when they
      // fit there, otherwise each bracket under it.
      ...(halves
        ? { text: halves.map(half), hang: 4, ...(lead ? { lead } : {}) }
        : { text: [itemLabel(item), ...groups(item.modifiers)], together: true }),
      ...(showPrices ? { right: amount(item.lineTotalCents) } : {}),
      bold: true,
      size,
    });
    if (item.isNew) blocks.push({ kind: "text", text: ">> NUOVO", bold: true, indent, hang: 2, size });
    if (item.variant) blocks.push({ kind: "text", text: item.variant, indent, hang: 2, size });
    // On the whole pizza of two halves: under them.
    if (halves && item.modifiers.length)
      blocks.push({ kind: "text", text: changes(item.modifiers), bold: true, indent, hang: 1, size });
    if (item.notes) blocks.push({ kind: "text", text: `! ${item.notes}`, bold: true, indent, hang: 2, size });
  }
  return blocks;
}

function collection(order: TicketOrder): Block[] {
  if (order.toCollectCents === null || order.paymentMethod === "ONLINE")
    return [{ kind: "text", text: "PAGATO ONLINE", align: "center", bold: true, size: "tall" }];
  const when = order.fulfillment === "DELIVERY" ? "ALLA CONSEGNA" : "AL RITIRO";
  return [
    { kind: "text", text: `DA INCASSARE ${when}`, align: "center", bold: true },
    {
      kind: "text",
      text: `${euro(order.toCollectCents)} - ${PAYMENT_LABEL[order.paymentMethod]}`,
      align: "center",
      bold: true,
      size: "tall",
      invert: true,
    },
  ];
}

/** Prices on a ticket with only part of the order (e.g. the drinks at the bar). */
function partialTotals(order: TicketOrder, items: TicketItem[], station: string): Block[] {
  const here = items.reduce((s, i) => s + i.lineTotalCents, 0);
  return [
    { kind: "rule" },
    { kind: "pair", left: `Totale ${station}`, right: euro(here) },
    { kind: "pair", left: "TOTALE COMANDA", right: euro(order.totalCents), bold: true },
  ];
}

function totals(order: TicketOrder): Block[] {
  const blocks: Block[] = [
    { kind: "rule" },
    { kind: "pair", left: "Subtotale", right: euro(order.subtotalCents) },
  ];
  if (order.discountCents > 0)
    blocks.push({
      kind: "pair",
      left: order.couponCode ? `Sconto (${order.couponCode})` : "Sconto",
      right: euro(-order.discountCents),
    });
  if (order.deliveryFeeCents > 0)
    blocks.push({ kind: "pair", left: "Consegna", right: euro(order.deliveryFeeCents) });
  if (order.serviceFeeCents > 0)
    blocks.push({
      kind: "pair",
      left: order.covers ? `Coperto (${order.covers})` : "Servizio",
      right: euro(order.serviceFeeCents),
    });
  if (order.tipCents > 0) blocks.push({ kind: "pair", left: "Mancia rider", right: euro(order.tipCents) });
  blocks.push({ kind: "pair", left: "TOTALE", right: euro(order.totalCents), bold: true, size: "tall" });
  return blocks;
}

/** "#LP1020" / "#LP1019, #LP1020". */
function numbers(from: string[]) {
  return `#${from.join(", #")}`;
}

/** Same dish, same changes, same price: one line when comande are put together. */
const sameItem = (i: TicketItem) =>
  JSON.stringify([
    i.name,
    i.code,
    i.variant,
    i.notes ?? "",
    i.categoryId,
    i.section?.name ?? null,
    i.unitPriceCents,
    i.modifiers.map((m) => `${m.removed ? "-" : "+"}${m.quantity}×${m.name}×${m.unitPriceCents}`).sort(),
    !!i.family,
    (i.halves ?? []).map((h) => [
      h.name,
      h.modifiers.map((m) => `${m.removed ? "-" : "+"}${m.quantity}×${m.name}×${m.unitPriceCents}`).sort(),
    ]),
  ]);

/**
 * Several comande of a table (or takeaway) as one, for a reprint "unite": the same dish ordered in
 * two of them reads "2x", totals add up. Where it goes and who it is for come from the latest one
 * (the customers may have moved), the time from the first.
 */
export function mergeTicketOrders(orders: readonly TicketOrder[]): TicketOrder {
  const first = orders[0]!;
  const last = orders.at(-1)!;
  const items = new Map<string, TicketItem>();
  for (const o of orders)
    for (const i of o.items) {
      const key = sameItem(i);
      const known = items.get(key);
      if (known) {
        known.quantity += i.quantity;
        known.lineTotalCents += i.lineTotalCents;
      } else items.set(key, { ...i, modifiers: [...i.modifiers] });
    }
  const sum = (pick: (o: TicketOrder) => number) => orders.reduce((s, o) => s + pick(o), 0);
  const notes = [...new Set(orders.flatMap((o) => (o.kitchenNotes?.trim() ? [o.kitchenNotes.trim()] : [])))];
  const covers = Math.max(0, ...orders.map((o) => o.covers ?? 0));
  return {
    ...last,
    number: first.number,
    covers: covers || null,
    sequence: null,
    tabTotalCents: null,
    placedAt: first.placedAt,
    confirmedAt: first.confirmedAt,
    kitchenNotes: notes.length ? notes.join(" · ") : null,
    items: [...items.values()],
    toCollectCents: orders.some((o) => o.toCollectCents === null) ? null : sum((o) => o.toCollectCents ?? 0),
    subtotalCents: sum((o) => o.subtotalCents),
    discountCents: sum((o) => o.discountCents),
    deliveryFeeCents: sum((o) => o.deliveryFeeCents),
    serviceFeeCents: sum((o) => o.serviceFeeCents),
    tipCents: sum((o) => o.tipCents),
    totalCents: sum((o) => o.totalCents),
  };
}

/**
 * "Cambia": what the station must not make any more, above what it makes instead: the whole
 * corrected order, in place of the comande it had printed, or (older tickets) the new dishes only.
 */
function changeBlocks(change: TicketContext["replaced"]): Block[] {
  if (!change?.items.length) return [];
  const many = change.from.length > 1;
  const instead: Block[] = change.kept
    ? [
        { kind: "text", text: "ORDINE CORRETTO", align: "center", bold: true, size: "big", invert: true },
        {
          kind: "text",
          text: `Fai questo al posto ${many ? "delle comande" : "della comanda"} ${numbers(change.from)}`,
          align: "center",
          bold: true,
        },
      ]
    : [{ kind: "text", text: "FAI INVECE", align: "center", bold: true, size: "big", invert: true }];
  return [
    { kind: "feed", lines: 1 },
    { kind: "text", text: "NON FARE PIÙ", align: "center", bold: true, size: "big", invert: true },
    { kind: "text", text: `(${many ? "comande" : "comanda"} ${numbers(change.from)})`, align: "center" },
    ...itemBlocks(change.items, false),
    { kind: "feed", lines: 1 },
    ...instead,
  ];
}

/** Prices of a corrected order ("Cambia"): what is left of the comande it replaces and the new dishes. */
function correctedTotals(all: TicketItem[], items: TicketItem[], station: string): Block[] {
  const sum = (list: TicketItem[]) => list.reduce((s, i) => s + i.lineTotalCents, 0);
  const blocks: Block[] = [{ kind: "rule" }];
  if (items.length !== all.length)
    blocks.push({ kind: "pair", left: `Totale ${station}`, right: euro(sum(items)) });
  blocks.push({ kind: "pair", left: "TOTALE ORDINE CORRETTO", right: euro(sum(all)), bold: true });
  return blocks;
}

/** The order ticket ("comanda") for one station; null when nothing of the order is made there. */
export function orderTicket(order: TicketOrder, ctx: TicketContext): TicketDocument | null {
  // "Cambia": the whole corrected order, what is left of the comande it replaces first.
  const kept = ctx.replaced?.items.length ? ctx.replaced.kept : null;
  const all = kept ? [...kept, ...order.items.map((i) => ({ ...i, isNew: true }))] : order.items;
  const items = itemsFor({ ...order, items: all }, ctx.categoryIds, ctx.sides);
  if (items.length === 0) return null;
  const filtered = items.length !== all.length;
  const count = items.reduce((n, i) => n + i.quantity, 0);

  const blocks: Block[] = [
    ...header(order, ctx, ctx.station.toUpperCase()),
    ...timing(order, ctx),
    ...customer(order),
    ...changeBlocks(ctx.replaced),
    ...itemBlocks(items, ctx.showPrices),
  ];
  if (order.kitchenNotes) {
    blocks.push(
      { kind: "rule" },
      {
        kind: "text",
        text: order.staff ? "NOTE ALLA COMANDA" : "NOTE PER LA CUCINA",
        bold: true,
        invert: true,
      },
      { kind: "text", text: order.kitchenNotes, bold: true, size: "tall" },
    );
  }
  if (ctx.showPrices && kept) blocks.push(...correctedTotals(all, items, ctx.station));
  else if (ctx.showPrices && !filtered) blocks.push(...totals(order));
  else if (ctx.showPrices) blocks.push(...partialTotals(order, items, ctx.station));
  else blocks.push({ kind: "rule" });
  if (ctx.showPrices && order.sequence && order.sequence > 1 && order.tabTotalCents)
    blocks.push({
      kind: "pair",
      left: order.fulfillment === "DINE_IN" ? "TOTALE TAVOLO (finora)" : "TOTALE ASPORTO (finora)",
      right: euro(order.tabTotalCents),
      bold: true,
    });
  blocks.push({ kind: "text", text: `Articoli: ${count}`, bold: true });
  if (filtered) {
    const others = all.length - items.length;
    blocks.push({
      kind: "text",
      text: `+ ${others} ${others === 1 ? "prodotto" : "prodotti"} su altre postazioni`,
    });
  }
  // Staff orders are paid at the till: no "to collect" box.
  if (!order.staff) blocks.push({ kind: "feed", lines: 1 }, ...collection(order));
  if (ctx.showPrices) blocks.push({ kind: "text", text: "Documento non fiscale", align: "center" });
  blocks.push(
    { kind: "feed", lines: 1 },
    {
      kind: "text",
      text: `${ctx.restaurantName} · stampato ${time(ctx.printedAt, ctx.timeZone)}`,
      align: "center",
    },
    { kind: "cut" },
  );
  return { blocks };
}

/** "TAVOLO 5" / "ASPORTO · ROSSI": where the dishes go, as a line of its own. */
export function destination(order: Pick<TicketOrder, "fulfillment" | "tableName" | "customerName">): string {
  if (order.fulfillment === "DINE_IN") return where(order);
  const name = order.customerName.trim();
  return name ? `${where(order)} · ${name.toUpperCase()}` : where(order);
}

/**
 * The customers moved (a takeaway that sits down, a table that takes it away, a change of table):
 * the stations that already printed their comande learn where the dishes go now.
 */
export function movedTicket(
  order: Pick<TicketOrder, "fulfillment" | "tableName" | "customerName" | "covers">,
  numbers: string[],
  from: string,
  ctx: Pick<TicketContext, "restaurantName" | "station" | "timeZone" | "printedAt">,
): TicketDocument {
  const blocks: Block[] = [
    { kind: "text", text: ctx.station.toUpperCase(), align: "center", bold: true },
    { kind: "text", text: "SPOSTATO", align: "center", bold: true, size: "big", invert: true },
    { kind: "feed", lines: 1 },
    {
      kind: "text",
      text: `Comand${numbers.length === 1 ? "a" : "e"} ${numbers.map((n) => `#${n}`).join(", ")}`,
      align: "center",
      bold: true,
    },
    { kind: "rule" },
    { kind: "text", text: "DA", align: "center" },
    { kind: "text", text: from.toUpperCase(), align: "center", bold: true, size: "tall" },
    { kind: "text", text: "A", align: "center" },
    { kind: "text", text: destination(order), align: "center", bold: true, size: "big" },
  ];
  if (order.fulfillment === "DINE_IN" && order.covers)
    blocks.push({ kind: "text", text: `Coperti: ${order.covers}`, align: "center", bold: true });
  blocks.push(
    { kind: "rule" },
    {
      kind: "text",
      text: order.fulfillment === "DINE_IN" ? "Servire al tavolo." : "Preparare per asporto.",
      align: "center",
      bold: true,
      size: "tall",
    },
    { kind: "feed", lines: 1 },
    { kind: "text", text: `${ctx.restaurantName} · ${time(ctx.printedAt, ctx.timeZone)}`, align: "center" },
    { kind: "cut" },
  );
  return { blocks };
}

/** Sent to the stations that already printed an order the restaurant then cancelled. */
export function cancellationTicket(
  order: Pick<TicketOrder, "number" | "fulfillment" | "customerName" | "tableName">,
  ctx: Pick<TicketContext, "restaurantName" | "station" | "timeZone" | "printedAt">,
  reason: string | null,
): TicketDocument {
  const blocks: Block[] = [
    { kind: "text", text: ctx.station.toUpperCase(), align: "center", bold: true },
    { kind: "text", text: "ORDINE ANNULLATO", align: "center", bold: true, size: "big", invert: true },
    { kind: "feed", lines: 1 },
    { kind: "text", text: `#${order.number}`, align: "center", bold: true, size: "big" },
    {
      kind: "text",
      text:
        order.fulfillment === "DINE_IN"
          ? where(order)
          : `${order.customerName} · ${order.fulfillment === "DELIVERY" ? "consegna" : "asporto"}`,
      align: "center",
      bold: order.fulfillment === "DINE_IN",
    },
    { kind: "rule" },
    { kind: "text", text: "Non preparare questo ordine.", align: "center", bold: true, size: "tall" },
  ];
  if (reason) blocks.push({ kind: "text", text: `Motivo: ${reason}`, align: "center" });
  blocks.push(
    { kind: "feed", lines: 1 },
    { kind: "text", text: `${ctx.restaurantName} · ${time(ctx.printedAt, ctx.timeZone)}`, align: "center" },
    { kind: "cut" },
  );
  return { blocks };
}

/**
 * Lines taken off a comanda the station had already printed (a mistake, a change of mind): "TOLTO",
 * so they are not prepared. Null when none of them is made at this station.
 */
export function removedTicket(
  order: Pick<TicketOrder, "number" | "fulfillment" | "tableName" | "customerName">,
  removed: TicketItem[],
  ctx: Pick<TicketContext, "restaurantName" | "station" | "timeZone" | "printedAt" | "categoryIds">,
): TicketDocument | null {
  const set = ctx.categoryIds?.length ? new Set(ctx.categoryIds) : null;
  const items = set ? removed.filter((i) => i.categoryId !== null && set.has(i.categoryId)) : removed;
  if (items.length === 0) return null;
  const count = items.reduce((n, i) => n + i.quantity, 0);
  const blocks: Block[] = [
    { kind: "text", text: ctx.station.toUpperCase(), align: "center", bold: true },
    { kind: "text", text: "TOLTO", align: "center", bold: true, size: "big", invert: true },
    { kind: "feed", lines: 1 },
    { kind: "text", text: `#${order.number}`, align: "center", bold: true, size: "big" },
    { kind: "text", text: destination(order), align: "center", bold: true, size: "big" },
    { kind: "feed", lines: 1 },
    { kind: "text", text: "Non preparare:", align: "center", bold: true, size: "tall" },
    ...itemBlocks(items, false),
    { kind: "rule" },
    { kind: "text", text: `Articoli tolti: ${count}`, bold: true },
    { kind: "feed", lines: 1 },
    { kind: "text", text: `${ctx.restaurantName} · ${time(ctx.printedAt, ctx.timeZone)}`, align: "center" },
    { kind: "cut" },
  ];
  return { blocks };
}

export interface TestTicketInfo {
  restaurantName: string;
  printerName: string;
  modelName: string;
  connection: string;
  columns: number;
  codePageLabel: string;
  timeZone: string;
  printedAt: Date;
}

/** Test page: proves the connection, the paper width, the accents and the cutter. */
export function testTicket(info: TestTicketInfo): TicketDocument {
  const ruler = Array.from({ length: info.columns }, (_, i) => String((i + 1) % 10)).join("");
  const blocks: Block[] = [
    { kind: "text", text: info.restaurantName.toUpperCase(), align: "center", bold: true, size: "big" },
    { kind: "text", text: "STAMPA DI PROVA", align: "center", bold: true, size: "tall", invert: true },
    { kind: "feed", lines: 1 },
    { kind: "pair", left: "Stampante", right: info.printerName },
    { kind: "pair", left: "Modello", right: info.modelName },
    { kind: "pair", left: "Collegamento", right: info.connection },
    { kind: "pair", left: "Caratteri per riga", right: String(info.columns) },
    { kind: "text", text: `Tabella: ${info.codePageLabel}` },
    {
      kind: "text",
      text: `Data: ${new Intl.DateTimeFormat("it-IT", {
        dateStyle: "short",
        timeStyle: "medium",
        timeZone: info.timeZone,
      }).format(info.printedAt)}`,
    },
    { kind: "rule" },
    { kind: "text", text: ruler },
    { kind: "text", text: "Accenti: à è é ì ò ù  À È É Ì Ò Ù  €" },
    { kind: "text", text: "Grassetto", bold: true },
    { kind: "text", text: "Testo alto", size: "tall" },
    { kind: "text", text: "GRANDE", size: "big" },
    { kind: "text", text: "Inverso", invert: true },
    { kind: "rule" },
    {
      kind: "text",
      text: "Se leggi bene questa pagina e la carta è tagliata, la stampante è collegata a Le Palme Pub.",
      align: "center",
    },
    { kind: "cut" },
  ];
  return { blocks };
}

/** What the end-of-day ticket shows (the "Chiusura" report). */
export interface DayCloseTicketReport {
  from: string;
  to: string;
  comande: number;
  tables: number;
  takeaways: number;
  covers: number;
  salesCents: number;
  coversCents: number;
  items: number;
  sections: {
    name: string;
    quantity: number;
    totalCents: number;
    products: { name: string; quantity: number; totalCents: number }[];
  }[];
  cancelled: { comande: number; totalCents: number };
  payments: { bills: number; cashCents: number; cardCents: number; totalCents: number };
  unrecorded?: { count: number; totalCents: number; labels: string[] };
  stillOpen: { count: number; totalCents: number; labels: string[] };
}

/**
 * "Chiusura di giornata" at the till: how many comande, how many of each product (by comanda
 * heading: PIZZE, BIRRE…), what was sold and what was collected, cash and card.
 */
export function dayCloseTicket(
  report: DayCloseTicketReport,
  info: { number: number; closedByName: string | null; automatic?: boolean; reprint?: boolean },
  ctx: Pick<TicketContext, "restaurantName" | "timeZone" | "printedAt">,
): TicketDocument {
  const at = (iso: string) =>
    new Intl.DateTimeFormat("it-IT", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      timeZone: ctx.timeZone,
    }).format(new Date(iso));
  const blocks: Block[] = [
    { kind: "text", text: ctx.restaurantName.toUpperCase(), align: "center", bold: true, size: "big" },
    { kind: "text", text: "CHIUSURA DI GIORNATA", align: "center", bold: true, size: "tall", invert: true },
  ];
  if (info.reprint) blocks.push({ kind: "text", text: "* COPIA *", align: "center", bold: true });
  blocks.push(
    { kind: "text", text: `Chiusura n. ${info.number}`, align: "center", bold: true },
    { kind: "text", text: `Dal ${at(report.from)} al ${at(report.to)}`, align: "center" },
    { kind: "rule", char: "=" },
    { kind: "pair", left: "COMANDE", right: String(report.comande), bold: true, size: "tall" },
    { kind: "pair", left: "Tavoli", right: String(report.tables), indent: 2 },
    { kind: "pair", left: "Coperti", right: String(report.covers), indent: 2 },
    { kind: "pair", left: "Asporto", right: String(report.takeaways), indent: 2 },
    { kind: "pair", left: "Prodotti", right: String(report.items), indent: 2 },
  );
  if (report.cancelled.comande)
    blocks.push({
      kind: "pair",
      left: `Annullate: ${report.cancelled.comande}`,
      right: amount(report.cancelled.totalCents),
      indent: 2,
    });

  for (const section of report.sections) {
    blocks.push(
      { kind: "feed", lines: 1 },
      { kind: "text", text: `${section.name} (${section.quantity})`, bold: true, size: "tall", invert: true },
    );
    const qtyWidth = Math.max(3, ...section.products.map((p) => `${p.quantity}x`.length));
    for (const p of section.products)
      blocks.push({
        kind: "row",
        cells: [{ text: `${p.quantity}x`, width: qtyWidth }],
        text: p.name,
        right: amount(p.totalCents),
      });
    blocks.push({ kind: "pair", left: "Totale", right: amount(section.totalCents), bold: true });
  }

  blocks.push(
    { kind: "feed", lines: 1 },
    { kind: "rule", char: "=" },
    { kind: "pair", left: "VENDUTO", right: euro(report.salesCents), bold: true, size: "tall" },
  );
  if (report.coversCents)
    blocks.push({ kind: "pair", left: "di cui coperto", right: amount(report.coversCents), indent: 2 });
  blocks.push(
    { kind: "rule" },
    { kind: "pair", left: "INCASSATO", right: euro(report.payments.totalCents), bold: true, size: "tall" },
    { kind: "pair", left: "Contanti", right: amount(report.payments.cashCents), indent: 2 },
    { kind: "pair", left: "Carta (POS)", right: amount(report.payments.cardCents), indent: 2 },
    { kind: "pair", left: "Conti chiusi", right: String(report.payments.bills), indent: 2 },
  );
  if (report.unrecorded?.count) {
    blocks.push(
      { kind: "rule" },
      {
        kind: "pair",
        left: `CHIUSI SENZA PAGAMENTO: ${report.unrecorded.count}`,
        right: amount(report.unrecorded.totalCents),
        bold: true,
      },
    );
    for (const label of report.unrecorded.labels) blocks.push({ kind: "text", text: label, indent: 2 });
  }
  if (report.stillOpen.count) {
    blocks.push(
      { kind: "rule" },
      {
        kind: "pair",
        left: `ANCORA APERTI: ${report.stillOpen.count}`,
        right: amount(report.stillOpen.totalCents),
        bold: true,
      },
    );
    for (const label of report.stillOpen.labels) blocks.push({ kind: "text", text: label, indent: 2 });
  }
  blocks.push(
    { kind: "rule" },
    {
      kind: "text",
      text: info.automatic
        ? `Chiusura automatica · ${at(report.to)}`
        : `${info.closedByName ? `Chiusura di ${info.closedByName} · ` : ""}${at(report.to)}`,
      align: "center",
    },
    { kind: "text", text: "Documento non fiscale", align: "center" },
    { kind: "cut" },
  );
  return { blocks };
}
