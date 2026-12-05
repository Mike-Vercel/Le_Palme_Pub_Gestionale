import "server-only";
import type { TicketItem } from "@lepalme/printing";
import type { FulfillmentType } from "@lepalme/types";
import { db, type Prisma } from "../../db";
import { logger } from "../../logger";
import { publish } from "../../realtime/bus";

/**
 * Print queue. Tickets are rows (print_jobs) created in the same transaction as the event that
 * causes them, so an accepted order always has its tickets, even if the print computer is off:
 * the local print service collects them as soon as it is back.
 */

type Tx = Prisma.TransactionClient;

/** After an admin request (test, reprint) the print computer stays fully awake this long. */
const WAKE_MS = 15 * 60_000;

interface OrderShape {
  fulfillmentType: FulfillmentType;
  categoryIds: Set<string>;
  /**
   * A comanda added later to a takeaway with nothing to prepare (drinks handed over at the
   * counter): it is not printed. A pizza more is.
   */
  nothingToPrepare: boolean;
}

async function orderShape(tx: Tx, orderId: string): Promise<OrderShape | null> {
  const order = await tx.order.findUnique({
    where: { id: orderId },
    select: {
      fulfillmentType: true,
      tabSequence: true,
      items: {
        select: {
          categoryId: true,
          category: { select: { needsPreparation: true } },
          product: { select: { categoryId: true, category: { select: { needsPreparation: true } } } },
        },
      },
    },
  });
  if (!order) return null;
  const takeawayAddition = order.fulfillmentType === "PICKUP" && (order.tabSequence ?? 1) > 1;
  return {
    fulfillmentType: order.fulfillmentType,
    // A line written by hand goes with its own section (none: the till only).
    categoryIds: new Set(
      order.items.flatMap((i) => {
        const id = i.product?.categoryId ?? i.categoryId;
        return id ? [id] : [];
      }),
    ),
    nothingToPrepare:
      takeawayAddition &&
      !order.items.some((i) => (i.product?.category ?? i.category)?.needsPreparation ?? true),
  };
}

type PrinterRouting = {
  categoryIds: string[];
  /** Printed here only together with a dish of `sideWithCategoryIds` (antipasti with pizzas). */
  sideCategoryIds: string[];
  sideWithCategoryIds: string[];
  fulfillmentTypes: FulfillmentType[];
};

const routingSelect = {
  id: true,
  agentId: true,
  autoPrint: true,
  copies: true,
  categoryIds: true,
  sideCategoryIds: true,
  sideWithCategoryIds: true,
  fulfillmentTypes: true,
} satisfies Prisma.PrinterSelect;

/**
 * The printer makes something of this order (category and order type filters). Its side categories
 * count only together with the dishes they go with: antipasti and drinks alone never reach the
 * pizzeria.
 */
export function takesOrder(
  printer: PrinterRouting,
  order: Pick<OrderShape, "fulfillmentType" | "categoryIds">,
) {
  if (printer.fulfillmentTypes.length > 0 && !printer.fulfillmentTypes.includes(order.fulfillmentType))
    return false;
  if (printer.categoryIds.length === 0 || printer.categoryIds.some((c) => order.categoryIds.has(c)))
    return true;
  return (
    printer.sideWithCategoryIds.some((c) => order.categoryIds.has(c)) &&
    printer.sideCategoryIds.some((c) => order.categoryIds.has(c))
  );
}

/** The printers that print this order by themselves once it is accepted. */
async function autoPrinters(tx: Tx, orderId: string) {
  const printers = await tx.printer.findMany({
    where: { isEnabled: true, autoPrint: true, agentId: { not: null } },
    select: routingSelect,
  });
  if (printers.length === 0) return [];
  const order = await orderShape(tx, orderId);
  // At a table every comanda prints; of a takeaway the additions only when there is something to
  // prepare (a pizza more, not a drink).
  if (!order || order.nothingToPrepare) return [];
  return printers.filter((p) => takesOrder(p, order));
}

/**
 * Tickets for an order just accepted: one per printer that prints automatically and prepares
 * something of it. The unique key "order:<order>:<printer>" makes a second automatic ticket for the
 * same order and printer impossible. Returns the print computers to wake.
 */
export async function queueAcceptedOrder(tx: Tx, orderId: string): Promise<string[]> {
  const targets = await autoPrinters(tx, orderId);
  if (targets.length === 0) return [];
  await tx.printJob.createMany({
    data: targets.map((p) => ({
      printerId: p.id,
      orderId,
      kind: "ORDER_AUTO" as const,
      dedupeKey: `order:${orderId}:${p.id}`,
      copies: p.copies,
    })),
    skipDuplicates: true,
  });
  return [...new Set(targets.map((p) => p.agentId!))];
}

/**
 * The order was cancelled: tickets not printed yet are dropped; the stations that already printed
 * it get an "ORDINE ANNULLATO" ticket (once per printer).
 */
export async function queueCancelledOrder(
  tx: Tx,
  orderId: string,
  opts: { tickets?: boolean } = {},
): Promise<string[]> {
  await tx.printJob.updateMany({
    where: { orderId, status: "PENDING", kind: { in: ["ORDER_AUTO", "ORDER_REPRINT"] } },
    data: { status: "CANCELLED", lastError: "Ordine annullato prima della stampa." },
  });
  // "Cambia" (the new comanda tells the stations) or "Togli" (prints nothing).
  if (opts.tickets === false) return [];
  const printed = await tx.printJob.findMany({
    where: {
      orderId,
      kind: { in: ["ORDER_AUTO", "ORDER_REPRINT"] },
      status: { in: ["PRINTED", "PRINTING"] },
      printer: { isEnabled: true, printCancellations: true, agentId: { not: null } },
    },
    distinct: ["printerId"],
    select: { printerId: true, printer: { select: { agentId: true } } },
  });
  if (printed.length === 0) return [];
  await tx.printJob.createMany({
    data: printed.map((j) => ({
      printerId: j.printerId,
      orderId,
      kind: "ORDER_CANCELLED" as const,
      dedupeKey: `cancel:${orderId}:${j.printerId}`,
    })),
    skipDuplicates: true,
  });
  return [...new Set(printed.map((j) => j.printer.agentId!))];
}

/**
 * The customers moved (takeaway → table, table → takeaway, another table): the stations that already
 * printed comande of the tab get a "SPOSTATO" ticket saying where the dishes go now. Comande still
 * waiting to print come out with the new destination anyway.
 */
export async function queueTabMoved(tx: Tx, tabId: string, from: string): Promise<string[]> {
  const orders = await tx.order.findMany({
    where: { tabId, cancelledAt: null },
    orderBy: { tabSequence: "desc" },
    select: { id: true },
  });
  if (orders.length === 0) return [];
  const printed = await tx.printJob.findMany({
    where: {
      orderId: { in: orders.map((o) => o.id) },
      kind: { in: ["ORDER_AUTO", "ORDER_REPRINT"] },
      status: { in: ["PRINTED", "PRINTING"] },
      printer: { isEnabled: true, agentId: { not: null } },
    },
    distinct: ["printerId"],
    select: { printerId: true, printer: { select: { agentId: true } } },
  });
  if (printed.length === 0) return [];
  await tx.printJob.createMany({
    data: printed.map((j) => ({
      printerId: j.printerId,
      // The latest comanda of the tab carries the new destination and the order numbers.
      orderId: orders[0]!.id,
      kind: "TAB_MOVED" as const,
      dedupeKey: `moved:${tabId}:${j.printerId}:${crypto.randomUUID()}`,
      detail: from,
    })),
  });
  return [...new Set(printed.map((j) => j.printer.agentId!))];
}

/**
 * The stations that already printed a comanda, each with the lines of `removed` it makes.
 * `present`: the comanda's sections before the change (antipasti count at the pizzeria only when it
 * had pizzas, as on its comanda).
 */
async function printedLines(
  tx: Tx,
  orderId: string,
  removed: TicketItem[],
  present: Set<string>,
  printer: Prisma.PrinterWhereInput = {},
) {
  if (removed.length === 0) return [];
  const printed = await tx.printJob.findMany({
    where: {
      orderId,
      kind: { in: ["ORDER_AUTO", "ORDER_REPRINT"] },
      status: { in: ["PRINTED", "PRINTING"] },
      printer: { isEnabled: true, agentId: { not: null }, ...printer },
    },
    distinct: ["printerId"],
    select: { printer: { select: routingSelect } },
  });
  return printed.flatMap(({ printer: p }) => {
    const sides = p.sideWithCategoryIds.some((c) => present.has(c)) ? p.sideCategoryIds : [];
    const mine =
      p.categoryIds.length === 0
        ? removed
        : removed.filter(
            (i) =>
              i.categoryId !== null && (p.categoryIds.includes(i.categoryId) || sides.includes(i.categoryId)),
          );
    return mine.length ? [{ printer: p, lines: mine }] : [];
  });
}

/** "TOLTO" tickets: each station with the lines it must not make. */
async function queueRemovedTickets(
  tx: Tx,
  orderId: string,
  tickets: { printer: { id: string; agentId: string | null }; lines: TicketItem[] }[],
): Promise<string[]> {
  if (tickets.length === 0) return [];
  await tx.printJob.createMany({
    data: tickets.map(({ printer, lines }) => ({
      printerId: printer.id,
      orderId,
      kind: "ITEMS_REMOVED" as const,
      dedupeKey: `removed:${orderId}:${printer.id}:${crypto.randomUUID()}`,
      detail: JSON.stringify(lines),
    })),
  });
  return [...new Set(tickets.map(({ printer }) => printer.agentId!))];
}

/**
 * What a comanda that replaces lines of the bill ("Cambia") carries: the lines it takes the place
 * of, and for each station that had printed them, the ones it makes ("NON FARE PIÙ" on top of the
 * new comanda) and what is left of the comande it had printed with them: its ticket is the whole
 * corrected order, in place of those comande.
 */
export interface ReplacedNote {
  /** The comande the lines were on. */
  from: string[];
  items: TicketItem[];
  stations: {
    printerId: string;
    items: TicketItem[];
    /** The comande this station had printed with those lines (absent on notes written before). */
    from?: string[];
    /** What is left of them, every station's part (absent on notes written before). */
    kept?: TicketItem[];
  }[];
}

export function readReplaced(value: unknown): ReplacedNote | null {
  const note = value as ReplacedNote | null;
  return note && Array.isArray(note.items) && Array.isArray(note.stations) && Array.isArray(note.from)
    ? note
    : null;
}

/**
 * "Cambia" (a Margherita that becomes a Diavola): the new comanda `orderId` takes the place of lines
 * of earlier comande. Each station that had printed them gets the whole corrected order on the new
 * comanda: "NON FARE PIÙ" the old lines, then what is left of the comande it had printed and the new
 * dishes, to make in place of those comande. A station left with nothing to make (the pizzeria, when
 * the only pizza becomes a salad) gets a "TOLTO" ticket instead. Call it after the new comanda's
 * lines are written, before it is accepted. Returns the print computers to wake.
 */
export async function queueReplacedLines(
  tx: Tx,
  orderId: string,
  sources: {
    orderId: string;
    number: string;
    removed: TicketItem[];
    present: Set<string>;
    /** What is left of that comanda (nothing once handed over: it is not made again). */
    kept: TicketItem[];
  }[],
): Promise<string[]> {
  const order = await orderShape(tx, orderId);
  type Station = { printer: Printed["printer"]; items: TicketItem[]; from: string[]; kept: TicketItem[] };
  type Printed = Awaited<ReturnType<typeof printedLines>>[number];
  const stations = new Map<string, Station>();
  const printedBySource = new Map<string, Printed[]>();
  for (const source of sources) {
    const printed = await printedLines(tx, source.orderId, source.removed, source.present);
    printedBySource.set(source.orderId, printed);
    for (const { printer, lines } of printed) {
      const station = stations.get(printer.id) ?? { printer, items: [], from: [], kept: [] };
      station.items.push(...lines);
      station.from.push(source.number);
      station.kept.push(...source.kept);
      stations.set(printer.id, station);
    }
  }
  // The stations that make something of the corrected order print it; the others get "TOLTO".
  const takers = [...stations.values()].filter((s) => {
    if (!order || !s.printer.autoPrint) return false;
    const categoryIds = new Set(order.categoryIds);
    for (const i of s.kept) if (i.categoryId) categoryIds.add(i.categoryId);
    return takesOrder(s.printer, { fulfillmentType: order.fulfillmentType, categoryIds });
  });
  const taking = new Set(takers.map((s) => s.printer.id));
  const agents = new Set<string>();
  for (const source of sources) {
    const removed = (printedBySource.get(source.orderId) ?? []).filter((p) => !taking.has(p.printer.id));
    for (const a of await queueRemovedTickets(tx, source.orderId, removed)) agents.add(a);
  }
  const note: ReplacedNote = {
    from: [...new Set(sources.map((s) => s.number))],
    items: sources.flatMap((s) => s.removed),
    stations: takers.map((s) => ({ printerId: s.printer.id, items: s.items, from: s.from, kept: s.kept })),
  };
  await tx.order.update({
    where: { id: orderId },
    data: { replaced: note as unknown as Prisma.InputJsonValue },
  });
  // Its ticket, even when the new dishes alone are not for it (a pizza that becomes a beer still
  // leaves the pizzeria the other pizzas of the comanda). Accepting the comanda adds no second one.
  if (takers.length) {
    await tx.printJob.createMany({
      data: takers.map((s) => ({
        printerId: s.printer.id,
        orderId,
        kind: "ORDER_AUTO" as const,
        dedupeKey: `order:${orderId}:${s.printer.id}`,
        copies: s.printer.copies,
      })),
      skipDuplicates: true,
    });
    for (const s of takers) agents.add(s.printer.agentId!);
  }
  return [...agents];
}

/**
 * Prints an order again: on one printer, or on the printers that printed it (or would have),
 * falling back to every active printer when none did. `onlyItsPart`: the one printer chosen prints
 * only if it makes something of the order (no empty pizzeria ticket for a round of beers).
 */
export async function queueReprint(
  orderId: string,
  printerId: string | null,
  requestedById: string | null,
  opts: { onlyItsPart?: boolean } = {},
): Promise<{ printers: number; agentIds: string[] }> {
  return db.$transaction(async (tx) => {
    const active = { isEnabled: true, agentId: { not: null } } satisfies Prisma.PrinterWhereInput;
    let printers = await tx.printer.findMany({
      where: printerId
        ? { id: printerId, ...active }
        : { ...active, jobs: { some: { orderId, kind: { in: ["ORDER_AUTO", "ORDER_REPRINT"] } } } },
      select: routingSelect,
    });
    if (printerId && opts.onlyItsPart && printers.length) {
      const order = await orderShape(tx, orderId);
      if (!order || !takesOrder(printers[0]!, order)) return { printers: 0, agentIds: [] };
    }
    if (!printerId && printers.length === 0) {
      const order = await orderShape(tx, orderId);
      const all = await tx.printer.findMany({ where: active, select: routingSelect });
      printers = order ? all.filter((p) => takesOrder(p, order)) : [];
      if (printers.length === 0) printers = all;
    }
    if (printers.length === 0) return { printers: 0, agentIds: [] };
    await tx.printJob.createMany({
      data: printers.map((p) => ({
        printerId: p.id,
        orderId,
        kind: "ORDER_REPRINT" as const,
        dedupeKey: `reprint:${orderId}:${p.id}:${crypto.randomUUID()}`,
        copies: p.copies,
        requestedById,
      })),
    });
    const agentIds = [...new Set(printers.map((p) => p.agentId!))];
    await tx.printAgent.updateMany({
      where: { id: { in: agentIds } },
      data: { wakeUntil: new Date(Date.now() + WAKE_MS) },
    });
    return { printers: printers.length, agentIds };
  });
}

/** A merged reprint's job: the comande it prints together, in their order. */
export function readMerged(detail: string | null | undefined): string[] | null {
  if (!detail?.startsWith("{")) return null;
  try {
    const merged = (JSON.parse(detail) as { merged?: unknown }).merged;
    return Array.isArray(merged) && merged.every((id) => typeof id === "string") && merged.length > 1
      ? (merged as string[])
      : null;
  } catch {
    return null;
  }
}

/**
 * "Ristampa" of several comande of a bill as one ticket ("unisci"), on the printer chosen, if it
 * makes something of them together (antipasti of one comanda go to the pizzeria with the pizzas of
 * another). The ticket reads them as one: see `ticketFor`.
 */
export async function queueMergedReprint(
  orderIds: string[],
  printerId: string,
  requestedById: string | null,
): Promise<{ printers: number; agentIds: string[] }> {
  return db.$transaction(async (tx) => {
    const printer = await tx.printer.findFirst({
      where: { id: printerId, isEnabled: true, agentId: { not: null } },
      select: routingSelect,
    });
    if (!printer) return { printers: 0, agentIds: [] };
    const shapes: OrderShape[] = [];
    // One query at a time: a transaction runs on one connection.
    for (const id of orderIds) {
      const shape = await orderShape(tx, id);
      if (shape) shapes.push(shape);
    }
    if (shapes.length === 0) return { printers: 0, agentIds: [] };
    const together = {
      fulfillmentType: shapes.at(-1)!.fulfillmentType,
      categoryIds: new Set(shapes.flatMap((s) => [...s.categoryIds])),
    };
    if (!takesOrder(printer, together)) return { printers: 0, agentIds: [] };
    const last = orderIds.at(-1)!;
    await tx.printJob.create({
      data: {
        printerId,
        orderId: last,
        kind: "ORDER_REPRINT",
        dedupeKey: `reprint:merged:${last}:${printerId}:${crypto.randomUUID()}`,
        copies: printer.copies,
        requestedById,
        detail: JSON.stringify({ merged: orderIds }),
      },
    });
    await tx.printAgent.updateMany({
      where: { id: printer.agentId! },
      data: { wakeUntil: new Date(Date.now() + WAKE_MS) },
    });
    return { printers: 1, agentIds: [printer.agentId!] };
  });
}

export async function queueTest(printerId: string, agentId: string, requestedById: string | null) {
  const [job] = await db.$transaction([
    db.printJob.create({
      data: {
        printerId,
        kind: "TEST",
        dedupeKey: `test:${printerId}:${crypto.randomUUID()}`,
        requestedById,
      },
    }),
    db.printAgent.update({ where: { id: agentId }, data: { wakeUntil: new Date(Date.now() + WAKE_MS) } }),
  ]);
  return job;
}

/**
 * The end-of-day report goes to the till: the printers that print prices (the bancone), or the
 * first active printer when none does. Returns the print computers to wake.
 */
export async function queueDayClose(
  tx: Tx,
  dayCloseId: string,
  requestedById: string | null,
  copy = false,
): Promise<string[]> {
  const active = await tx.printer.findMany({
    where: { isEnabled: true, agentId: { not: null } },
    orderBy: { position: "asc" },
    select: { id: true, agentId: true, showPrices: true },
  });
  const till = active.filter((p) => p.showPrices);
  const targets = till.length ? till : active.slice(0, 1);
  if (targets.length === 0) return [];
  await tx.printJob.createMany({
    data: targets.map((p) => ({
      printerId: p.id,
      kind: "DAY_CLOSE" as const,
      detail: copy ? `${dayCloseId}:copia` : dayCloseId,
      dedupeKey: copy
        ? `dayclose:${dayCloseId}:${p.id}:${crypto.randomUUID()}`
        : `dayclose:${dayCloseId}:${p.id}`,
      requestedById,
    })),
    skipDuplicates: true,
  });
  const agentIds = [...new Set(targets.map((p) => p.agentId!))];
  await tx.printAgent.updateMany({
    where: { id: { in: agentIds } },
    data: { wakeUntil: new Date(Date.now() + WAKE_MS) },
  });
  return agentIds;
}

/** Wakes the print computers waiting for tickets (instant print while the restaurant is open). */
/** Staff using the gestionale keep the print computers fully awake this long after the last use. */
const IN_USE_WAKE_MS = 20 * 60_000;
/** At most one write per server instance in this time (the app checks in every minute or so). */
const IN_USE_REFRESH_MS = 2 * 60_000;
let inUseRefreshedAt = 0;

/**
 * Someone has the gestionale open: the print computers stay fully awake (tickets print at once)
 * whatever the opening hours say, the pub working late included. Without anyone in the app they
 * fall back to checking every minute.
 */
export async function keepPrintersAwake(now = Date.now()): Promise<void> {
  if (now - inUseRefreshedAt < IN_USE_REFRESH_MS) return;
  inUseRefreshedAt = now;
  try {
    await db.printAgent.updateMany({
      where: {
        OR: [{ wakeUntil: null }, { wakeUntil: { lt: new Date(now + IN_USE_WAKE_MS - IN_USE_REFRESH_MS) } }],
      },
      data: { wakeUntil: new Date(now + IN_USE_WAKE_MS) },
    });
  } catch (error) {
    inUseRefreshedAt = 0;
    logger.warn("keep printers awake failed", { error });
  }
}

export async function nudgeAgents(agentIds: string[], orderId: string | null = null): Promise<void> {
  try {
    for (const agentId of agentIds) await publish([`print:${agentId}`], { type: "print.queued", agentId });
    if (agentIds.length) await publish(["kitchen"], { type: "print.updated", printerId: null, orderId });
  } catch (error) {
    // The print computer also checks on its own: a lost nudge only delays the ticket a little.
    logger.warn("print nudge failed", { error });
  }
}
