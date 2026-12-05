import "server-only";
import type {
  DayCloseDTO,
  DayCloseReportDTO,
  DayCloseScreenDTO,
  DayCloseSectionDTO,
  DayCloseSummaryDTO,
} from "@lepalme/types";
import type { Viewer } from "../../auth/session";
import { audit } from "../../audit";
import { db, type Prisma } from "../../db";
import { AppError } from "../../errors";
import { dayCutoff } from "@lepalme/domain";
import { logger } from "../../logger";
import { closeExpiredOrder } from "../orders/commands";
import { tabLabel, tabUpdated } from "../orders/tabs";
import { nudgeAgents, queueDayClose } from "../printing/queue";
import { getRestaurantConfig } from "../restaurant";

/**
 * "Chiusura di giornata": at the end of the service the owner closes the day and gets the report
 * (printed at the till too): how many comande, how many pizzas, beers… of everything, what was sold
 * and what was collected, cash and card. A day runs from the previous closure to this one, so a
 * service past midnight is one day.
 */

type Client = Prisma.TransactionClient | typeof db;

/** Comande without a heading on the menu (a product deleted since) go here. */
const OTHER = "ALTRO";

export async function dayCloseReport(client: Client, from: Date, to: Date): Promise<DayCloseReportDTO> {
  const [orders, bills, legacyPayments, open, partPayments] = await Promise.all([
    client.order.findMany({
      where: { placedAt: { gte: from, lt: to }, confirmedAt: { not: null } },
      select: {
        id: true,
        tabId: true,
        fulfillmentType: true,
        covers: true,
        serviceFeeCents: true,
        totalCents: true,
        cancelledAt: true,
        tab: { select: { kind: true, covers: true } },
        items: {
          select: {
            name: true,
            variantName: true,
            quantity: true,
            lineTotalCents: true,
            product: {
              select: { category: { select: { name: true, position: true, ticketSection: true } } },
            },
            category: { select: { name: true, position: true, ticketSection: true } },
          },
        },
      },
    }),
    client.tab.findMany({
      where: { closedAt: { gte: from, lt: to } },
      select: {
        paidCashCents: true,
        paidCardCents: true,
        kind: true,
        tableName: true,
        customerName: true,
        orders: {
          orderBy: { tabSequence: "asc" },
          select: { displayNumber: true, totalCents: true, cancelledAt: true },
        },
        payments: { select: { cashCents: true, cardCents: true } },
      },
    }),
    // Comande sent before tables had bills: their cash/POS payment, when it was collected.
    client.payment.findMany({
      where: {
        status: "SUCCEEDED",
        succeededAt: { gte: from, lt: to },
        provider: { in: ["CASH", "POS"] },
        order: { tabId: null },
      },
      select: { provider: true, amountCents: true },
    }),
    client.tab.findMany({
      where: { closedAt: null, openedAt: { lt: to } },
      orderBy: { openedAt: "asc" },
      select: {
        kind: true,
        tableName: true,
        customerName: true,
        orders: {
          orderBy: { tabSequence: "asc" },
          select: { displayNumber: true, totalCents: true, cancelledAt: true },
        },
        payments: { select: { cashCents: true, cardCents: true } },
      },
    }),
    // Parts of a bill paid before it was closed ("le birre le pago io"): counted when paid.
    client.tabPayment.findMany({
      where: { createdAt: { gte: from, lt: to } },
      select: { cashCents: true, cardCents: true },
    }),
  ]);
  const prepaid = (t: { payments: { cashCents: number; cardCents: number }[] }) =>
    t.payments.reduce((s, p) => s + p.cashCents + p.cardCents, 0);
  // Still to collect on a bill: its comande, less what was paid before closing.
  const toCollect = (t: (typeof open)[number]) =>
    Math.max(0, t.orders.filter((o) => !o.cancelledAt).reduce((s, o) => s + o.totalCents, 0) - prepaid(t));

  const active = orders.filter((o) => !o.cancelledAt);
  const cancelled = orders.filter((o) => o.cancelledAt);

  // Tables and takeaways: one per bill, however many additions.
  const tables = new Map<string, number>();
  const takeaways = new Set<string>();
  for (const o of active) {
    const key = o.tabId ?? o.id;
    const atTable = o.tab ? o.tab.kind === "TABLE" : o.fulfillmentType === "DINE_IN";
    if (atTable) tables.set(key, o.tab ? o.tab.covers : (o.covers ?? 0));
    else takeaways.add(key);
  }

  const sections = new Map<
    string,
    { position: number; products: Map<string, DayCloseSectionDTO["products"][number]> }
  >();
  for (const o of active)
    for (const item of o.items) {
      const category = item.product?.category ?? item.category ?? null;
      const name = (category?.ticketSection || category?.name || OTHER).toUpperCase();
      const section = sections.get(name) ?? { position: category?.position ?? 9999, products: new Map() };
      section.position = Math.min(section.position, category?.position ?? 9999);
      sections.set(name, section);
      const label = item.variantName ? `${item.name} (${item.variantName})` : item.name;
      const product = section.products.get(label) ?? { name: label, quantity: 0, totalCents: 0 };
      product.quantity += item.quantity;
      product.totalCents += item.lineTotalCents;
      section.products.set(label, product);
    }

  const paid = bills.filter((b) => b.paidCashCents !== null || b.paidCardCents !== null);
  const unrecorded = bills
    .filter((b) => b.paidCashCents === null && b.paidCardCents === null)
    .map((t) => ({
      label: tabLabel(t, t.orders[0]?.displayNumber ?? null),
      totalCents: toCollect(t),
    }));
  const cashCents =
    paid.reduce((s, b) => s + (b.paidCashCents ?? 0), 0) +
    partPayments.reduce((s, p) => s + p.cashCents, 0) +
    legacyPayments.filter((p) => p.provider === "CASH").reduce((s, p) => s + p.amountCents, 0);
  const cardCents =
    paid.reduce((s, b) => s + (b.paidCardCents ?? 0), 0) +
    partPayments.reduce((s, p) => s + p.cardCents, 0) +
    legacyPayments.filter((p) => p.provider === "POS").reduce((s, p) => s + p.amountCents, 0);

  const stillOpen = open.map((t) => ({
    label: tabLabel(t, t.orders[0]?.displayNumber ?? null),
    totalCents: toCollect(t),
  }));

  return {
    from: from.toISOString(),
    to: to.toISOString(),
    comande: active.length,
    tables: tables.size,
    takeaways: takeaways.size,
    covers: [...tables.values()].reduce((s, n) => s + n, 0),
    salesCents: active.reduce((s, o) => s + o.totalCents, 0),
    coversCents: active.reduce((s, o) => s + o.serviceFeeCents, 0),
    items: active.reduce((s, o) => s + o.items.reduce((n, i) => n + i.quantity, 0), 0),
    sections: [...sections.entries()]
      .sort(([a, x], [b, y]) => x.position - y.position || a.localeCompare(b, "it"))
      .map(([name, s]) => {
        const products = [...s.products.values()].sort(
          (a, b) => b.quantity - a.quantity || a.name.localeCompare(b.name, "it"),
        );
        return {
          name,
          quantity: products.reduce((n, p) => n + p.quantity, 0),
          totalCents: products.reduce((n, p) => n + p.totalCents, 0),
          products,
        };
      }),
    cancelled: {
      comande: cancelled.length,
      totalCents: cancelled.reduce((s, o) => s + o.totalCents, 0),
    },
    payments: {
      // Tables whose comande were all cancelled close at zero: not a bill.
      bills: paid.filter((b) => (b.paidCashCents ?? 0) + (b.paidCardCents ?? 0) + prepaid(b) > 0).length,
      cashCents,
      cardCents,
      totalCents: cashCents + cardCents,
    },
    unrecorded: {
      count: unrecorded.length,
      totalCents: unrecorded.reduce((s, t) => s + t.totalCents, 0),
      labels: unrecorded.map((t) => t.label),
    },
    stillOpen: {
      count: stillOpen.length,
      totalCents: stillOpen.reduce((s, t) => s + t.totalCents, 0),
      labels: stillOpen.map((t) => t.label),
    },
  };
}

type DayCloseRow = Prisma.DayCloseGetPayload<object>;

function summary(row: DayCloseRow): DayCloseSummaryDTO {
  const report = row.report as unknown as DayCloseReportDTO;
  return {
    id: row.id,
    number: row.number,
    from: row.fromAt.toISOString(),
    closedAt: row.closedAt.toISOString(),
    closedByName: row.closedByName,
    automatic: !row.closedById,
    comande: report.comande,
    salesCents: report.salesCents,
    paidCents: report.payments.totalCents,
  };
}

/**
 * Where the day being closed starts: the previous closure; before the very first one, the last
 * 06:00 before `to` (earlier comande, e.g. the trial ones, are not part of it).
 */
async function periodStart(last: Pick<DayCloseRow, "closedAt"> | null, to: Date): Promise<Date> {
  if (last) return last.closedAt;
  const config = await getRestaurantConfig();
  return dayCutoff(new Date(to.getTime() - 1), config.timezone);
}

export async function dayCloseScreen(): Promise<DayCloseScreenDTO> {
  const history = await db.dayClose.findMany({ orderBy: { number: "desc" }, take: 30 });
  const last = history[0] ?? null;
  const now = new Date();
  const current = await dayCloseReport(db, await periodStart(last, now), now);
  return { current, last: last ? summary(last) : null, history: history.map(summary) };
}

export async function getDayClose(id: string): Promise<DayCloseDTO> {
  const row = await db.dayClose.findUnique({ where: { id } });
  if (!row) throw new AppError("NOT_FOUND", "Chiusura non trovata.");
  return { ...summary(row), report: row.report as unknown as DayCloseReportDTO };
}

/** Who closes: a person, or the app at 06:00. */
type Closer = { viewer: Viewer } | { automatic: true };

const AUTOMATIC_NAME = "Chiusura automatica";

/**
 * Closes the day up to `to`: the report from the previous closure is kept as it is and printed at
 * the till. Tables still open block a closure by hand unless `force` (they go on the next day's
 * report); the automatic closure closes them, without a payment (nobody recorded one).
 */
async function closeDayAt(
  to: Date,
  closer: Closer,
  input: { force: boolean; print: boolean },
): Promise<{ row: DayCloseRow; printers: number } | null> {
  const automatic = "automatic" in closer;
  const actor = automatic ? null : closer.viewer;
  const result = await db.$transaction(async (tx) => {
    // One closure at a time (two phones pressing "Chiudi", or a phone and the 06:00 run, make one).
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('lepalme:day-close'))`;
    const last = await tx.dayClose.findFirst({ orderBy: { number: "desc" } });
    if (automatic && last && last.closedAt >= to) return null;
    const from = await periodStart(last, to);
    let forgotten: string[] = [];
    if (automatic) {
      const open = await tx.tab.findMany({
        where: { closedAt: null, openedAt: { lt: to } },
        select: { id: true },
      });
      forgotten = open.map((t) => t.id);
      // Closed just before 06:00, so they belong to the day being closed.
      if (forgotten.length)
        await tx.tab.updateMany({
          where: { id: { in: forgotten } },
          data: { closedAt: new Date(to.getTime() - 1), closedById: null, closedByName: AUTOMATIC_NAME },
        });
    }
    const report = await dayCloseReport(tx, from, to);
    if (
      report.comande === 0 &&
      report.payments.totalCents === 0 &&
      report.cancelled.comande === 0 &&
      report.unrecorded.count === 0
    ) {
      if (automatic) return null;
      throw new AppError("CONFLICT", "Niente da chiudere: nessuna comanda dall'ultima chiusura.");
    }
    if (report.stillOpen.count && !input.force)
      throw new AppError(
        "CONFLICT",
        `Ci sono ancora ${report.stillOpen.count === 1 ? "un conto aperto" : `${report.stillOpen.count} conti aperti`} (${report.stillOpen.labels.slice(0, 4).join(", ")}${report.stillOpen.count > 4 ? "…" : ""}): chiudili, oppure conferma per passarli alla prossima giornata.`,
        { fieldErrors: { force: ["open-tabs"] } },
      );
    const row = await tx.dayClose.create({
      data: {
        number: (last?.number ?? 0) + 1,
        fromAt: from,
        closedAt: to,
        closedById: actor?.userId ?? null,
        closedByName: actor?.name ?? AUTOMATIC_NAME,
        report: report as unknown as Prisma.InputJsonValue,
      },
    });
    const agentIds = input.print ? await queueDayClose(tx, row.id, actor?.userId ?? null) : [];
    await audit(
      {
        actor,
        action: automatic ? "day.closed.automatic" : "day.closed",
        entityType: "DayClose",
        entityId: row.id,
        after: {
          number: row.number,
          comande: report.comande,
          salesCents: report.salesCents,
          cashCents: report.payments.cashCents,
          cardCents: report.payments.cardCents,
          stillOpen: report.stillOpen.count,
          closedWithoutPayment: report.unrecorded.count,
        },
      },
      tx,
    );
    const orders = forgotten.length
      ? await tx.order.findMany({
          where: { tabId: { in: forgotten }, cancelledAt: null, deliveredAt: null },
          select: { id: true },
        })
      : [];
    return { row, agentIds, orders, forgotten };
  });
  if (!result) return null;
  // The forgotten tables' comande are marked served ("chiuso automaticamente"), like a bill closed
  // by hand.
  for (const o of result.orders)
    await closeExpiredOrder(o.id, to, "Chiuso con la chiusura automatica delle 6:00").catch(() => null);
  for (const tabId of result.forgotten) await tabUpdated(tabId);
  await nudgeAgents(result.agentIds);
  const printers = result.agentIds.length
    ? await db.printJob.count({ where: { kind: "DAY_CLOSE", detail: result.row.id } })
    : 0;
  return { row: result.row, printers };
}

/** "Chiusura" by hand: from the previous closure to now. */
export async function closeDay(
  input: { force: boolean; print: boolean },
  actor: Viewer,
): Promise<{ close: DayCloseDTO; printers: number }> {
  const done = await closeDayAt(new Date(), { viewer: actor }, input);
  if (!done) throw new AppError("CONFLICT", "Niente da chiudere: nessuna comanda dall'ultima chiusura.");
  return {
    close: { ...summary(done.row), report: done.row.report as unknown as DayCloseReportDTO },
    printers: done.printers,
  };
}

/** The 06:00 boundary already checked by this server (nothing left to close before it). */
let checkedCutoff = 0;

/**
 * Nobody closed the day: at 06:00 (restaurant time) the app closes it, up to 06:00. Runs from the
 * daily cron and from ordinary traffic; a boundary already closed costs one query, then nothing.
 */
export async function autoCloseDay(now = new Date()): Promise<{ number: number } | null> {
  const config = await getRestaurantConfig();
  const cutoff = dayCutoff(now, config.timezone);
  if (checkedCutoff === cutoff.getTime()) return null;
  const last = await db.dayClose.findFirst({ orderBy: { number: "desc" }, select: { closedAt: true } });
  const from = await periodStart(last, cutoff);
  if (from >= cutoff) {
    checkedCutoff = cutoff.getTime();
    return null;
  }
  const [comande, open] = await Promise.all([
    db.order.count({ where: { placedAt: { gte: from, lt: cutoff }, confirmedAt: { not: null } } }),
    db.tab.count({ where: { closedAt: null, openedAt: { lt: cutoff } } }),
  ]);
  if (comande === 0 && open === 0) {
    checkedCutoff = cutoff.getTime();
    return null;
  }
  // Nobody is at the bancone at 06:00: kept in the list, printed only if someone asks.
  const done = await closeDayAt(cutoff, { automatic: true }, { force: true, print: false });
  checkedCutoff = cutoff.getTime();
  if (done) logger.info("day closed automatically", { number: done.row.number, to: cutoff.toISOString() });
  return done ? { number: done.row.number } : null;
}

/** Prints a closure: marked "COPIA" when it was printed before (closed without printing: the original). */
export async function printDayClose(id: string, actor: Viewer): Promise<{ printers: number }> {
  const agentIds = await db.$transaction(async (tx) => {
    const row = await tx.dayClose.findUnique({ where: { id }, select: { id: true } });
    if (!row) throw new AppError("NOT_FOUND", "Chiusura non trovata.");
    const printed = await tx.printJob.count({ where: { kind: "DAY_CLOSE", detail: { startsWith: id } } });
    return queueDayClose(tx, id, actor.userId, printed > 0);
  });
  await nudgeAgents(agentIds);
  if (agentIds.length === 0) throw new AppError("CONFLICT", "Nessuna stampante attiva: controlla Stampanti.");
  return { printers: agentIds.length };
}
