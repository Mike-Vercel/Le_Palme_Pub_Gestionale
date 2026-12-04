import type { Block, RowCell, TicketDocument } from "./document";

/**
 * Ticket contents: what the kitchen (or the till) needs to prepare and hand over an order.
 * Pure functions over plain data, so the same ticket prints on any printer and is testable.
 */

export interface TicketModifier {
  name: string;
  quantity: number;
  unitPriceCents: number;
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
}

export interface TicketOrder {
  number: string;
  fulfillment: "DELIVERY" | "PICKUP";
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
  timeZone: string;
  printedAt: Date;
  /** Printed again on request. */
  reprint?: boolean;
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

/** Items this station prepares. */
export function itemsFor(order: TicketOrder, categoryIds: string[] | null): TicketItem[] {
  if (!categoryIds || categoryIds.length === 0) return order.items;
  const set = new Set(categoryIds);
  return order.items.filter((i) => i.categoryId !== null && set.has(i.categoryId));
}

function header(order: TicketOrder, ctx: TicketContext, title: string): Block[] {
  const blocks: Block[] = [];
  if (ctx.reprint) blocks.push({ kind: "text", text: "*** RISTAMPA ***", align: "center", bold: true });
  blocks.push(
    { kind: "text", text: title, align: "center", bold: true, size: "tall" },
    { kind: "text", text: `#${order.number}`, align: "center", bold: true, size: "big", invert: true },
    { kind: "feed", lines: 1 },
    {
      kind: "text",
      text: order.fulfillment === "DELIVERY" ? "CONSEGNA" : "RITIRO",
      align: "center",
      bold: true,
      size: "big",
    },
  );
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
      text: `PROGRAMMATO: ${verb} ${when}`,
      align: "center",
      bold: true,
      size: "tall",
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
  const blocks: Block[] = [
    { kind: "rule", char: "=" },
    { kind: "text", text: order.customerName, bold: true, size: "tall" },
  ];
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

/**
 * Items as a till receipt: quantity, unit price, code and name, line total. Without prices only
 * the quantity column is kept.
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

  const blocks: Block[] = [
    { kind: "rule" },
    {
      kind: "row",
      cells: cells("Qtà", "Prezzo"),
      text: "Descrizione",
      ...(showPrices ? { right: "Euro" } : {}),
    },
  ];
  for (const item of items) {
    blocks.push({
      kind: "row",
      cells: cells(qty(item), amount(item.unitPriceCents)),
      text: itemLabel(item),
      ...(showPrices ? { right: amount(item.lineTotalCents) } : {}),
      bold: true,
    });
    if (item.variant) blocks.push({ kind: "text", text: item.variant, indent, hang: 2 });
    for (const m of item.modifiers) {
      // Already in the unit price: shown for reference, not added again.
      const extra = showPrices && m.unitPriceCents > 0 ? ` (+${amount(m.unitPriceCents * m.quantity)})` : "";
      blocks.push({
        kind: "text",
        text: `+ ${m.quantity > 1 ? `${m.quantity}x ` : ""}${m.name}${extra}`,
        indent,
        hang: 2,
      });
    }
    if (item.notes) blocks.push({ kind: "text", text: `! ${item.notes}`, bold: true, indent, hang: 2 });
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
    blocks.push({ kind: "pair", left: "Servizio", right: euro(order.serviceFeeCents) });
  if (order.tipCents > 0) blocks.push({ kind: "pair", left: "Mancia rider", right: euro(order.tipCents) });
  blocks.push({ kind: "pair", left: "TOTALE", right: euro(order.totalCents), bold: true, size: "tall" });
  return blocks;
}

/** The order ticket ("comanda") for one station; null when nothing of the order is made there. */
export function orderTicket(order: TicketOrder, ctx: TicketContext): TicketDocument | null {
  const items = itemsFor(order, ctx.categoryIds);
  if (items.length === 0) return null;
  const filtered = items.length !== order.items.length;
  const count = items.reduce((n, i) => n + i.quantity, 0);

  const blocks: Block[] = [
    ...header(order, ctx, ctx.station.toUpperCase()),
    ...timing(order, ctx),
    ...customer(order),
    ...itemBlocks(items, ctx.showPrices && !filtered),
  ];
  if (order.kitchenNotes) {
    blocks.push(
      { kind: "rule" },
      { kind: "text", text: "NOTE PER LA CUCINA", bold: true, invert: true },
      { kind: "text", text: order.kitchenNotes, bold: true, size: "tall" },
    );
  }
  if (ctx.showPrices && !filtered) blocks.push(...totals(order));
  else blocks.push({ kind: "rule" });
  blocks.push({ kind: "text", text: `Articoli: ${count}`, bold: true });
  if (filtered) {
    const others = order.items.length - items.length;
    blocks.push({
      kind: "text",
      text: `+ ${others} ${others === 1 ? "prodotto" : "prodotti"} su altre postazioni`,
    });
  }
  blocks.push({ kind: "feed", lines: 1 }, ...collection(order));
  if (ctx.showPrices && !filtered)
    blocks.push({ kind: "text", text: "Documento non fiscale", align: "center" });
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

/** Sent to the stations that already printed an order the restaurant then cancelled. */
export function cancellationTicket(
  order: Pick<TicketOrder, "number" | "fulfillment" | "customerName">,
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
      text: `${order.customerName} · ${order.fulfillment === "DELIVERY" ? "consegna" : "ritiro"}`,
      align: "center",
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
