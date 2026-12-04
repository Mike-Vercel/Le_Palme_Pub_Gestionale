import "server-only";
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
  fulfillmentTypes: FulfillmentType[];
};

const routingSelect = {
  id: true,
  agentId: true,
  copies: true,
  categoryIds: true,
  fulfillmentTypes: true,
} satisfies Prisma.PrinterSelect;

/** The printer makes something of this order (category and order type filters). */
export function takesOrder(
  printer: PrinterRouting,
  order: Pick<OrderShape, "fulfillmentType" | "categoryIds">,
) {
  if (printer.fulfillmentTypes.length > 0 && !printer.fulfillmentTypes.includes(order.fulfillmentType))
    return false;
  return printer.categoryIds.length === 0 || printer.categoryIds.some((c) => order.categoryIds.has(c));
}

/**
 * Tickets for an order just accepted: one per printer that prints automatically and prepares
 * something of it. The unique key "order:<order>:<printer>" makes a second automatic ticket for the
 * same order and printer impossible. Returns the print computers to wake.
 */
export async function queueAcceptedOrder(tx: Tx, orderId: string): Promise<string[]> {
  const printers = await tx.printer.findMany({
    where: { isEnabled: true, autoPrint: true, agentId: { not: null } },
    select: routingSelect,
  });
  if (printers.length === 0) return [];
  const order = await orderShape(tx, orderId);
  // At a table every comanda prints; of a takeaway the additions only when there is something to
  // prepare (a pizza more, not a drink).
  if (!order || order.nothingToPrepare) return [];
  const targets = printers.filter((p) => takesOrder(p, order));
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
export async function queueCancelledOrder(tx: Tx, orderId: string): Promise<string[]> {
  await tx.printJob.updateMany({
    where: { orderId, status: "PENDING", kind: { in: ["ORDER_AUTO", "ORDER_REPRINT"] } },
    data: { status: "CANCELLED", lastError: "Ordine annullato prima della stampa." },
  });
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
 * Prints an order again: on one printer, or on the printers that printed it (or would have),
 * falling back to every active printer when none did.
 */
export async function queueReprint(
  orderId: string,
  printerId: string | null,
  requestedById: string | null,
): Promise<{ printers: number; agentIds: string[] }> {
  return db.$transaction(async (tx) => {
    const active = { isEnabled: true, agentId: { not: null } } satisfies Prisma.PrinterWhereInput;
    let printers = await tx.printer.findMany({
      where: printerId
        ? { id: printerId, ...active }
        : { ...active, jobs: { some: { orderId, kind: { in: ["ORDER_AUTO", "ORDER_REPRINT"] } } } },
      select: routingSelect,
    });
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
