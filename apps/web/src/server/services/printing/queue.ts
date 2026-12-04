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
}

async function orderShape(tx: Tx, orderId: string): Promise<OrderShape | null> {
  const order = await tx.order.findUnique({
    where: { id: orderId },
    select: { fulfillmentType: true, items: { select: { product: { select: { categoryId: true } } } } },
  });
  if (!order) return null;
  return {
    fulfillmentType: order.fulfillmentType,
    categoryIds: new Set(order.items.flatMap((i) => (i.product?.categoryId ? [i.product.categoryId] : []))),
  };
}

/** The printer makes something of this order (category and order type filters). */
function takesOrder(
  printer: { categoryIds: string[]; fulfillmentTypes: FulfillmentType[] },
  order: OrderShape,
): boolean {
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
    select: { id: true, agentId: true, copies: true, categoryIds: true, fulfillmentTypes: true },
  });
  if (printers.length === 0) return [];
  const order = await orderShape(tx, orderId);
  if (!order) return [];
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
      select: { id: true, agentId: true, copies: true, categoryIds: true, fulfillmentTypes: true },
    });
    if (!printerId && printers.length === 0) {
      const order = await orderShape(tx, orderId);
      const all = await tx.printer.findMany({
        where: active,
        select: { id: true, agentId: true, copies: true, categoryIds: true, fulfillmentTypes: true },
      });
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

/** Wakes the print computers waiting for tickets (instant print while the restaurant is open). */
export async function nudgeAgents(agentIds: string[], orderId: string | null = null): Promise<void> {
  try {
    for (const agentId of agentIds) await publish([`print:${agentId}`], { type: "print.queued", agentId });
    if (agentIds.length) await publish(["kitchen"], { type: "print.updated", printerId: null, orderId });
  } catch (error) {
    // The print computer also checks on its own: a lost nudge only delays the ticket a little.
    logger.warn("print nudge failed", { error });
  }
}
