import "server-only";
import {
  computeTotals,
  defaultServedCents,
  isMealSection,
  pizzaPriceCents,
  servedPriceCents,
  tableDisplayName,
} from "@lepalme/domain";
import type { OpenTabDTO, OrderStatus, TabDetailDTO } from "@lepalme/types";
import type { TicketItem } from "@lepalme/printing";
import type { TabCloseInput, TabPayInput, TabRemoveInput } from "@lepalme/validation";
import type { Viewer } from "../../auth/session";
import { audit } from "../../audit";
import { db, type Prisma } from "../../db";
import { AppError } from "../../errors";
import { publish } from "../../realtime/bus";
import { nudgeAgents, queueTabMoved, readReplaced } from "../printing/queue";
import { ticketItemInclude, toTicketItem } from "../printing/render";
import { loadRestaurantConfig } from "../restaurant";
import { runOrderCommand } from "./commands";
import { shownLine } from "./staff-extras";

/**
 * Open tables and takeaways ("conti"): every comanda of a table, from the first to the last
 * addition, until it is paid. A new comanda at an open table is added to it; customers who move
 * (a takeaway that sits down, a table that takes it away) take their comande with them.
 */

type Tx = Prisma.TransactionClient;

/** Coperto is food service: 10% VAT like the dishes. */
export const COVER_VAT_BPS = 1000;

/** What an unnamed takeaway is called on the order lists. */
export const UNNAMED_TAKEAWAY = "Asporto";

/** What tells whether a line is a meal (pizza, panino, hamburger). */
const mealSelect = {
  product: { select: { category: { select: { name: true, ticketSection: true, position: true } } } },
  category: { select: { name: true, ticketSection: true, position: true } },
} satisfies Prisma.OrderItemSelect;

function isMeal(i: Prisma.OrderItemGetPayload<{ select: typeof mealSelect }>): boolean {
  const category = i.product?.category ?? i.category;
  return !!category && isMealSection(category);
}

const summarySelect = {
  id: true,
  kind: true,
  tableId: true,
  tableName: true,
  customerName: true,
  customerPhone: true,
  pickupAt: true,
  covers: true,
  openedAt: true,
  openedByName: true,
  closedAt: true,
  closedByName: true,
  paidCashCents: true,
  paidCardCents: true,
  orders: {
    orderBy: { tabSequence: "asc" },
    select: {
      displayNumber: true,
      cancelledAt: true,
      totalCents: true,
      placedAt: true,
      items: { select: mealSelect },
    },
  },
  payments: { select: { cashCents: true, cardCents: true } },
} satisfies Prisma.TabSelect;

type TabSummaryRow = Prisma.TabGetPayload<{ select: typeof summarySelect }>;

/** "Sala 1 · Tavolo 5", "Asporto · Rossi", or "Asporto LP1012" when there is no name. */
export function tabLabel(
  tab: Pick<TabSummaryRow, "kind" | "tableName" | "customerName">,
  firstNumber: string | null,
): string {
  if (tab.kind === "TABLE") {
    const table = tab.tableName ?? "Tavolo";
    // A name the waiter wrote to remember the table by.
    return tab.customerName ? `${table} · ${tab.customerName}` : table;
  }
  if (tab.customerName) return `Asporto · ${tab.customerName}`;
  return firstNumber ? `Asporto ${firstNumber}` : "Asporto";
}

function toSummary(t: TabSummaryRow): OpenTabDTO {
  const active = t.orders.filter((o) => !o.cancelledAt);
  return {
    id: t.id,
    kind: t.kind,
    tableId: t.tableId,
    label: tabLabel(t, t.orders[0]?.displayNumber ?? null),
    customerName: t.customerName,
    customerPhone: t.customerPhone,
    pickupAt: t.pickupAt?.toISOString() ?? null,
    covers: t.covers,
    openedAt: t.openedAt.toISOString(),
    openedByName: t.openedByName,
    served: t.kind === "TABLE" && active.some((o) => o.items.some(isMeal)),
    comande: active.length,
    totalCents: active.reduce((s, o) => s + o.totalCents, 0),
    paidCents: t.payments.reduce((s, p) => s + p.cashCents + p.cardCents, 0),
    lastOrderAt: t.orders.at(-1)?.placedAt.toISOString() ?? null,
  };
}

export async function listOpenTabs(): Promise<OpenTabDTO[]> {
  const tabs = await db.tab.findMany({
    where: { closedAt: null },
    orderBy: { openedAt: "asc" },
    select: summarySelect,
  });
  return tabs.map(toSummary);
}

function orderStatus(o: { status: string }): OrderStatus {
  return o.status as OrderStatus;
}

export async function getTab(tabId: string): Promise<TabDetailDTO> {
  const [tab, config] = await Promise.all([
    db.tab.findUnique({
      where: { id: tabId },
      select: {
        ...summarySelect,
        orders: {
          orderBy: { tabSequence: "asc" },
          select: {
            id: true,
            displayNumber: true,
            tabSequence: true,
            placedAt: true,
            takenByName: true,
            status: true,
            cancelledAt: true,
            kitchenNotes: true,
            replaced: true,
            subtotalCents: true,
            serviceFeeCents: true,
            totalCents: true,
            items: {
              orderBy: { position: "asc" },
              select: {
                id: true,
                quantity: true,
                name: true,
                variantName: true,
                notes: true,
                unitPriceCents: true,
                lineTotalCents: true,
                paidQuantity: true,
                asStarter: true,
                ...mealSelect,
                modifiers: { select: { name: true, quantity: true, groupName: true, unitPriceCents: true } },
              },
            },
          },
        },
        payments: {
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            createdAt: true,
            createdByName: true,
            cashCents: true,
            cardCents: true,
            lines: true,
          },
        },
      },
    }),
    loadRestaurantConfig(),
  ]);
  if (!tab) throw new AppError("NOT_FOUND", "Conto non trovato.");
  const prepaidCash = tab.payments.reduce((s, p) => s + p.cashCents, 0);
  const prepaidCard = tab.payments.reduce((s, p) => s + p.cardCents, 0);
  return {
    ...toSummary(tab),
    closedAt: tab.closedAt?.toISOString() ?? null,
    closedByName: tab.closedByName,
    // The whole bill: what was paid before closing and the rest at the end.
    paidCashCents: tab.paidCashCents === null ? null : tab.paidCashCents + prepaidCash,
    paidCardCents: tab.paidCardCents === null ? null : tab.paidCardCents + prepaidCard,
    coverChargeCents: config.coverChargeCents,
    paidCovers: paidCoversOf(tab.payments),
    orders: tab.orders.map((o) => ({
      id: o.id,
      number: o.displayNumber,
      sequence: o.tabSequence ?? 1,
      placedAt: o.placedAt.toISOString(),
      takenByName: o.takenByName,
      status: orderStatus(o),
      cancelled: !!o.cancelledAt,
      notes: o.kitchenNotes,
      replaced:
        readReplaced(o.replaced)
          ?.items.map((i) => `${i.quantity}× ${lineName({ name: i.name, variantName: i.variant })}`)
          .join(", ") ?? null,
      subtotalCents: o.subtotalCents,
      serviceFeeCents: o.serviceFeeCents,
      totalCents: o.totalCents,
      items: o.items.map((i) => {
        const shown = shownLine(i.name, i.modifiers);
        const category = i.product?.category ?? i.category;
        return {
          id: i.id,
          quantity: i.quantity,
          name: shown.name,
          variant: i.variantName,
          modifiers: shown.modifiers.map(({ name, quantity, removed }) => ({ name, quantity, removed })),
          notes: i.notes,
          unitPriceCents: i.unitPriceCents,
          lineTotalCents: i.lineTotalCents,
          paidQuantity: i.paidQuantity,
          asStarter: i.asStarter,
          // As the comanda prints it: "come antipasto" with the antipasti, at the top.
          section: i.asStarter
            ? { name: "ANTIPASTI", position: -1 }
            : category
              ? { name: category.ticketSection?.trim() || category.name, position: category.position }
              : null,
        };
      }),
    })),
    payments: tab.payments.map((p) => ({
      id: p.id,
      createdAt: p.createdAt.toISOString(),
      byName: p.createdByName,
      cashCents: p.cashCents,
      cardCents: p.cardCents,
      lines: paymentLines(p.lines).map((l) => ({ name: l.name, quantity: l.quantity })),
    })),
  };
}

/** A line paid before closing, as kept on the payment. */
interface PaidLine {
  /** Empty for the coperti. */
  itemId: string;
  quantity: number;
  name: string;
  cents: number;
  /** The coperti of `quantity` people ("pago io per 2"), not a dish. */
  covers?: true;
}

function paymentLines(lines: Prisma.JsonValue): PaidLine[] {
  return Array.isArray(lines) ? (lines as unknown as PaidLine[]) : [];
}

/** How many coperti the part payments of a bill paid. */
function paidCoversOf(payments: { lines: Prisma.JsonValue }[]): number {
  return payments.reduce(
    (s, p) => s + paymentLines(p.lines).reduce((n, l) => n + (l.covers ? l.quantity : 0), 0),
    0,
  );
}

async function paidCoversIn(tx: Tx, tabId: string): Promise<number> {
  return paidCoversOf(await tx.tabPayment.findMany({ where: { tabId }, select: { lines: true } }));
}

/** Fewer coperti than those already paid would leave money paid for nothing. */
function keepPaidCovers(covers: number, paid: number) {
  if (covers < paid)
    throw new AppError(
      "VALIDATION_FAILED",
      `${paid === 1 ? "Un coperto è già pagato" : `${paid} coperti sono già pagati`}: annulla quel pagamento per metterne di meno.`,
    );
}

/**
 * The price of the first `n` of a line of `quantity`: paid a few at a time, the parts add up to the
 * line total to the cent.
 */
function shareOf(lineTotalCents: number, quantity: number, n: number): number {
  return Math.round((lineTotalCents * n) / quantity);
}

/** "Cuddiruni rosso (Grande)": the choice in the name (with the modifiers), the format in brackets. */
function lineName(i: {
  name: string;
  variantName: string | null;
  modifiers?: { name: string; quantity: number; groupName: string; unitPriceCents: number }[];
}): string {
  const name = i.modifiers ? shownLine(i.name, i.modifiers).name : i.name;
  return i.variantName ? `${name} (${i.variantName})` : name;
}

/** Locks the tab until the transaction ends: additions and moves of one tab never interleave. */
export async function lockTab(tx: Tx, tabId: string) {
  await tx.$queryRaw`SELECT id FROM tabs WHERE id = ${tabId}::uuid FOR UPDATE`;
  return tx.tab.findUnique({ where: { id: tabId } });
}

async function lockOpenTab(tx: Tx, tabId: string) {
  const tab = await lockTab(tx, tabId);
  if (!tab) throw new AppError("NOT_FOUND", "Conto non trovato.");
  if (tab.closedAt) throw new AppError("CONFLICT", "Questo conto è già stato chiuso. Ricarica la pagina.");
  return tab;
}

/**
 * The coperto is charged once per tab, on its first comanda still standing: when the number of
 * guests changes (or the comanda that carried it is cancelled) that order's totals follow.
 */
export async function chargeCovers(tx: Tx, tabId: string, covers: number): Promise<void> {
  const orders = await tx.order.findMany({
    where: { tabId },
    orderBy: { tabSequence: "asc" },
    select: {
      id: true,
      cancelledAt: true,
      serviceFeeCents: true,
      items: { select: { lineTotalCents: true, vatRateBps: true } },
    },
  });
  const carrier = orders.find((o) => !o.cancelledAt);
  if (!carrier) return;
  const config = await loadRestaurantConfig();
  const fee = covers * config.coverChargeCents;
  for (const o of orders) {
    const serviceFeeCents = o.id === carrier.id ? fee : 0;
    if (o.serviceFeeCents === serviceFeeCents || o.cancelledAt) continue;
    const totals = computeTotals({
      lines: o.items.map((i) => ({
        lineTotalCents: i.lineTotalCents,
        vatRateBps: i.vatRateBps,
        discountEligible: false,
      })),
      itemsDiscountCents: 0,
      deliveryFeeCents: 0,
      deliveryDiscountCents: 0,
      deliveryVatRateBps: config.deliveryFeeVatRateBps,
      serviceFeeCents,
      serviceFeeVatRateBps: COVER_VAT_BPS,
      tipCents: 0,
    });
    await tx.order.update({
      where: { id: o.id },
      data: {
        serviceFeeCents: totals.serviceFeeCents,
        taxCents: totals.taxCents,
        totalCents: totals.totalCents,
        vatBreakdown: totals.vatBreakdown as unknown as Prisma.InputJsonValue,
      },
    });
    await tx.payment.updateMany({
      where: { orderId: o.id, provider: "CASH", status: "PENDING" },
      data: { amountCents: totals.totalCents },
    });
  }
  await tx.order.updateMany({
    where: { tabId, fulfillmentType: "DINE_IN" },
    data: { covers },
  });
}

/**
 * One of the tab's comande was cancelled (same transaction): the coperto moves to the first comanda
 * still standing; with none left the tab closes on its own (nothing to pay, the table is free).
 */
export async function afterTabOrderCancelled(tx: Tx, tabId: string): Promise<void> {
  const tab = await lockTab(tx, tabId);
  if (!tab || tab.closedAt) return;
  const standing = await tx.order.count({ where: { tabId, cancelledAt: null } });
  if (standing === 0) {
    await tx.tab.update({
      where: { id: tabId },
      data: { closedAt: new Date(), closedByName: "Comande annullate", paidCashCents: 0, paidCardCents: 0 },
    });
    return;
  }
  // The last pizza gone: the drinks are no longer "servito".
  await repriceTab(tx, tabId);
  if (tab.kind === "TABLE" && tab.covers) await chargeCovers(tx, tabId, tab.covers);
}

async function announce(tabId: string): Promise<void> {
  try {
    await publish(["kitchen"], { type: "tabs.updated", tabId });
  } catch {
    // Phones refresh the open tabs on their own as well.
  }
}

export async function tabUpdated(tabId: string): Promise<void> {
  await announce(tabId);
}

/** More (or fewer) guests at an open table. */
export async function setTabCovers(tabId: string, covers: number, actor: Viewer): Promise<TabDetailDTO> {
  await db.$transaction(async (tx) => {
    const tab = await lockOpenTab(tx, tabId);
    if (tab.kind !== "TABLE") throw new AppError("VALIDATION_FAILED", "I coperti si contano solo al tavolo.");
    if (tab.covers === covers) return;
    keepPaidCovers(covers, await paidCoversIn(tx, tabId));
    await tx.tab.update({ where: { id: tabId }, data: { covers } });
    await chargeCovers(tx, tabId, covers);
    await audit(
      {
        actor,
        action: "tab.covers",
        entityType: "Tab",
        entityId: tabId,
        before: { covers: tab.covers },
        after: { covers },
      },
      tx,
    );
  });
  await announce(tabId);
  return getTab(tabId);
}

/** A name for a takeaway (or a different one). */
export async function renameTab(
  tabId: string,
  customerName: string | null,
  actor: Viewer,
): Promise<TabDetailDTO> {
  await db.$transaction(async (tx) => {
    const tab = await lockOpenTab(tx, tabId);
    await tx.tab.update({ where: { id: tabId }, data: { customerName } });
    if (tab.kind === "TAKEAWAY")
      await tx.order.updateMany({
        where: { tabId },
        data: { customerName: customerName ?? UNNAMED_TAKEAWAY },
      });
    await audit(
      {
        actor,
        action: "tab.renamed",
        entityType: "Tab",
        entityId: tabId,
        before: { customerName: tab.customerName },
        after: { customerName },
      },
      tx,
    );
  });
  await announce(tabId);
  return getTab(tabId);
}

/**
 * Table to takeaway or takeaway to table: no "SPOSTATO" ticket for now. The owner put it on hold
 * on 2026-12-05 and will decide later whether it is needed. A change of table still prints one.
 * Set to true to print these moves too.
 */
const PRINT_TABLE_TAKEAWAY_MOVES = false;

export type TabMove =
  | { mode: "TABLE"; tableId: string; covers?: number | undefined }
  | { mode: "TAKEAWAY"; customerName: string | null };

/**
 * Customers who move: a takeaway that sits down at a table, a table that takes it away, a change of
 * table. Their comande follow them. On a change of table the stations that already printed them get
 * a "SPOSTATO" ticket, so the pizzas are served at the right table (see PRINT_TABLE_TAKEAWAY_MOVES).
 */
export async function moveTab(tabId: string, move: TabMove, actor: Viewer): Promise<TabDetailDTO> {
  const agentIds = await db.$transaction(async (tx) => {
    const tab = await lockOpenTab(tx, tabId);
    const first = await tx.order.findFirst({
      where: { tabId },
      orderBy: { tabSequence: "asc" },
      select: { displayNumber: true },
    });
    const from = tabLabel(tab, first?.displayNumber ?? null);

    if (move.mode === "TABLE") {
      const table = await tx.diningTable.findUnique({ where: { id: move.tableId }, include: { room: true } });
      if (!table) throw new AppError("NOT_FOUND", "Tavolo non trovato: ricarica la pagina.");
      if (!table.isActive) throw new AppError("VALIDATION_FAILED", `Il tavolo ${table.label} è fuori uso.`);
      const tableName = tableDisplayName(table.room.name, table.label);
      if (tab.kind === "TABLE" && tab.tableId === table.id)
        throw new AppError("VALIDATION_FAILED", `Sono già al ${tableName}.`);
      const busy = await tx.tab.findFirst({
        where: { tableId: table.id, closedAt: null, id: { not: tabId } },
        select: { id: true },
      });
      if (busy)
        throw new AppError(
          "CONFLICT",
          `Il ${tableName} ha già un conto aperto: chiudilo o spostalo prima di portarci questi clienti.`,
        );
      const covers = move.covers ?? (tab.kind === "TABLE" ? tab.covers : 0);
      keepPaidCovers(covers, await paidCoversIn(tx, tabId));
      await tx.tab.update({
        where: { id: tabId },
        data: { kind: "TABLE", tableId: table.id, tableName, covers, pickupAt: null },
      });
      await tx.order.updateMany({
        where: { tabId },
        data: {
          fulfillmentType: "DINE_IN",
          tableId: table.id,
          tableName,
          customerName: tableName,
          customerPhone: null,
          isScheduled: false,
          scheduledFor: null,
        },
      });
      // A takeaway sitting down: with a pizza or a panino the drinks become "servito".
      if (tab.kind !== "TABLE") await repriceTab(tx, tabId);
      await chargeCovers(tx, tabId, covers);
    } else {
      if (tab.kind === "TAKEAWAY") throw new AppError("VALIDATION_FAILED", "È già un asporto.");
      keepPaidCovers(0, await paidCoversIn(tx, tabId));
      const customerName = move.customerName ?? tab.customerName;
      await tx.tab.update({
        where: { id: tabId },
        data: { kind: "TAKEAWAY", tableId: null, tableName: null, covers: 0, customerName },
      });
      await tx.order.updateMany({
        where: { tabId },
        data: {
          fulfillmentType: "PICKUP",
          tableId: null,
          tableName: null,
          covers: null,
          customerName: customerName ?? UNNAMED_TAKEAWAY,
        },
      });
      // Taken away after all: the takeaway prices.
      await repriceTab(tx, tabId);
      await chargeCovers(tx, tabId, 0);
    }

    const kindChanged = (move.mode === "TABLE") !== (tab.kind === "TABLE");
    const agents = kindChanged && !PRINT_TABLE_TAKEAWAY_MOVES ? [] : await queueTabMoved(tx, tabId, from);
    await audit(
      {
        actor,
        action: "tab.moved",
        entityType: "Tab",
        entityId: tabId,
        before: { kind: tab.kind, tableName: tab.tableName, customerName: tab.customerName },
        after: move,
      },
      tx,
    );
    return agents;
  });
  await nudgeAgents(agentIds);
  await announce(tabId);
  return getTab(tabId);
}

/**
 * Someone pays their part before the bill is closed (their drinks, their pizza, the coperti of the
 * people they pay for): those lines stay on the bill, marked paid, and what is still to collect goes
 * down. The day close counts the money now.
 */
export async function payTabLines(tabId: string, input: TabPayInput, actor: Viewer): Promise<TabDetailDTO> {
  await db.$transaction(async (tx) => {
    const tab = await lockOpenTab(tx, tabId);
    const items = await tx.orderItem.findMany({
      where: { id: { in: input.lines.map((l) => l.itemId) }, order: { tabId, cancelledAt: null } },
      select: {
        id: true,
        name: true,
        variantName: true,
        quantity: true,
        paidQuantity: true,
        lineTotalCents: true,
        modifiers: { select: { name: true, quantity: true, groupName: true, unitPriceCents: true } },
      },
    });
    if (items.length !== input.lines.length)
      throw new AppError("CONFLICT", "Il conto è cambiato nel frattempo: ricarica la pagina.");
    const byId = new Map(items.map((i) => [i.id, i]));
    const lines: PaidLine[] = [];
    for (const l of input.lines) {
      const item = byId.get(l.itemId)!;
      const left = item.quantity - item.paidQuantity;
      if (l.quantity > left)
        throw new AppError(
          "CONFLICT",
          left === 0 ? `${lineName(item)}: già pagato.` : `${lineName(item)}: ne restano da pagare ${left}.`,
        );
      const cents =
        shareOf(item.lineTotalCents, item.quantity, item.paidQuantity + l.quantity) -
        shareOf(item.lineTotalCents, item.quantity, item.paidQuantity);
      lines.push({ itemId: item.id, quantity: l.quantity, name: lineName(item), cents });
      await tx.orderItem.update({
        where: { id: item.id },
        data: { paidQuantity: { increment: l.quantity } },
      });
    }
    if (input.covers > 0) {
      const paid = await paidCoversIn(tx, tabId);
      const left = tab.kind === "TABLE" ? tab.covers - paid : 0;
      if (input.covers > left)
        throw new AppError(
          "CONFLICT",
          left === 0
            ? "I coperti sono già tutti pagati."
            : `Coperti: ne ${left === 1 ? "resta da pagare 1" : `restano da pagare ${left}`}.`,
        );
      // As charged on the bill: the coperti add up to it to the cent.
      const fee = await tx.order.aggregate({
        where: { tabId, cancelledAt: null },
        _sum: { serviceFeeCents: true },
      });
      const all = fee._sum.serviceFeeCents ?? 0;
      lines.push({
        itemId: "",
        quantity: input.covers,
        name: "Coperto",
        cents: shareOf(all, tab.covers, paid + input.covers) - shareOf(all, tab.covers, paid),
        covers: true,
      });
    }
    const cents = lines.reduce((s, l) => s + l.cents, 0);
    const payment = await tx.tabPayment.create({
      data: {
        tabId,
        cashCents: input.method === "CASH" ? cents : 0,
        cardCents: input.method === "CARD" ? cents : 0,
        lines: lines as unknown as Prisma.InputJsonValue,
        createdById: actor.userId,
        createdByName: actor.name,
      },
    });
    await audit(
      {
        actor,
        action: "tab.part_paid",
        entityType: "Tab",
        entityId: tabId,
        after: { paymentId: payment.id, method: input.method, cents, lines, covers: input.covers },
      },
      tx,
    );
  });
  await announce(tabId);
  return getTab(tabId);
}

/** A part payment recorded by mistake: its lines are to be paid again. */
export async function undoTabPayment(tabId: string, paymentId: string, actor: Viewer): Promise<TabDetailDTO> {
  await db.$transaction(async (tx) => {
    await lockOpenTab(tx, tabId);
    const payment = await tx.tabPayment.findFirst({ where: { id: paymentId, tabId } });
    if (!payment) throw new AppError("NOT_FOUND", "Pagamento non trovato: ricarica la pagina.");
    // The coperti paid are simply to pay again: nothing to mark on the dishes.
    for (const l of paymentLines(payment.lines).filter((x) => !x.covers))
      await tx.orderItem.updateMany({
        where: { id: l.itemId, paidQuantity: { gte: l.quantity } },
        data: { paidQuantity: { decrement: l.quantity } },
      });
    await tx.tabPayment.delete({ where: { id: paymentId } });
    await audit(
      {
        actor,
        action: "tab.part_payment_undone",
        entityType: "Tab",
        entityId: tabId,
        before: {
          paymentId,
          cashCents: payment.cashCents,
          cardCents: payment.cardCents,
          lines: payment.lines,
        },
      },
      tx,
    );
  });
  await announce(tabId);
  return getTab(tabId);
}

/**
 * Lines taken off an open bill (a mistake, a change of mind). Paid ones cannot be. Nothing prints;
 * a comanda left with nothing is cancelled (its tickets not printed yet are dropped, the coperto
 * moves to the next comanda).
 */
export async function removeTabLines(
  tabId: string,
  input: TabRemoveInput,
  actor: Viewer,
): Promise<TabDetailDTO> {
  const config = await loadRestaurantConfig();
  // "Togli" prints nothing (the owner's choice): no "TOLTO", no "ORDINE ANNULLATO".
  const cancel = await db.$transaction(async (tx) => {
    await lockOpenTab(tx, tabId);
    const { sources, log } = await takeTabLines(
      tx,
      tabId,
      input.lines,
      config.deliveryFeeVatRateBps,
      "togliere",
    );
    // The last pizza taken off: the drinks are no longer "servito".
    await repriceTab(tx, tabId);
    await audit(
      { actor, action: "tab.lines_removed", entityType: "Tab", entityId: tabId, after: { lines: log } },
      tx,
    );
    return sources.filter((s) => s.emptied).map((s) => s.orderId);
  });
  // A comanda left with nothing is cancelled as a whole.
  for (const orderId of cancel)
    await runOrderCommand(
      orderId,
      { type: "CANCEL", reason: "Tolto dal conto" },
      {
        actor: "staff",
        userId: actor.userId,
        role: actor.role,
        note: "Tolto tutto dal conto",
        noTickets: true,
      },
    );
  await announce(tabId);
  return getTab(tabId);
}

/** A comanda some lines were taken off, and what went (as its stations printed it). */
export interface TakenLines {
  orderId: string;
  number: string;
  removed: TicketItem[];
  /** Its sections before the change (antipasti at the pizzeria only with pizzas). */
  present: Set<string>;
  /** What is left of it ("Cambia" prints it with the new dishes); nothing once handed over. */
  kept: TicketItem[];
  /** Nothing left of it and not handed over yet: the caller cancels it as a whole. */
  emptied: boolean;
}

/**
 * Takes lines off an open bill ("Togli", or the old dish of a "Cambia"): how many of each, never
 * more than is unpaid. The comande keep the rest and are totalled again; a comanda left with
 * nothing keeps its lines, to be cancelled whole. Call it with the tab locked.
 */
export async function takeTabLines(
  tx: Tx,
  tabId: string,
  lines: { itemId: string; quantity: number }[],
  deliveryVatRateBps: number,
  verb: "togliere" | "cambiare",
): Promise<{ sources: TakenLines[]; log: { order: string; name: string; quantity: number }[] }> {
  const items = await tx.orderItem.findMany({
    where: { id: { in: lines.map((l) => l.itemId) }, order: { tabId, cancelledAt: null } },
    include: ticketItemInclude,
  });
  if (items.length !== lines.length)
    throw new AppError("CONFLICT", "Il conto è cambiato nel frattempo: ricarica la pagina.");
  const take = new Map(lines.map((l) => [l.itemId, l.quantity]));
  const most = verb === "togliere" ? "toglierne" : "cambiarne";
  for (const item of items) {
    const n = take.get(item.id)!;
    const free = item.quantity - item.paidQuantity;
    if (n > free)
      throw new AppError(
        "CONFLICT",
        free === 0
          ? `${lineName(item)}: è già pagato, non si può ${verb}.`
          : item.paidQuantity === 0
            ? `${lineName(item)}: sul conto ${item.quantity === 1 ? "ce n'è 1" : `ce ne sono ${item.quantity}`}.`
            : `${lineName(item)}: ${item.paidQuantity} già ${item.paidQuantity === 1 ? "pagato" : "pagati"}, puoi ${most} al massimo ${free}.`,
      );
  }
  const orders = await tx.order.findMany({
    where: { id: { in: [...new Set(items.map((i) => i.orderId))] } },
    orderBy: { tabSequence: "asc" },
    select: {
      id: true,
      displayNumber: true,
      deliveredAt: true,
      serviceFeeCents: true,
      items: { orderBy: { position: "asc" }, include: ticketItemInclude },
    },
  });
  const sources: TakenLines[] = [];
  const log: { order: string; name: string; quantity: number }[] = [];
  for (const order of orders) {
    const mine = items.filter((i) => i.orderId === order.id);
    for (const i of mine)
      log.push({ order: order.displayNumber, name: lineName(i), quantity: take.get(i.id)! });
    const emptied = !order.deliveredAt && order.items.every((i) => (take.get(i.id) ?? 0) === i.quantity);
    sources.push({
      orderId: order.id,
      number: order.displayNumber,
      removed: mine.map((i) => toTicketItem(i, take.get(i.id)!)),
      present: new Set(order.items.flatMap((i) => [i.product?.categoryId ?? i.categoryId ?? ""])),
      kept: order.deliveredAt
        ? []
        : order.items.flatMap((i) => {
            const left = i.quantity - (take.get(i.id) ?? 0);
            return left > 0 ? [toTicketItem(i, left)] : [];
          }),
      emptied,
    });
    if (emptied) continue;
    for (const i of mine) {
      const left = i.quantity - take.get(i.id)!;
      if (left === 0) await tx.orderItem.delete({ where: { id: i.id } });
      else
        await tx.orderItem.update({
          where: { id: i.id },
          data: { quantity: left, lineTotalCents: i.unitPriceCents * left },
        });
    }
    await retotalOrder(tx, order.id, order.serviceFeeCents, deliveryVatRateBps);
  }
  return { sources, log };
}

/**
 * The drinks of a bill cost "servito" only at a table with at least one pizza or panino (antipasti
 * do not count): with the first pizza, or once it goes, or when the customers move between table
 * and takeaway, every line takes its price again. Prices typed by the waiter and lines already
 * paid stay as they were.
 */
export async function repriceTab(tx: Tx, tabId: string): Promise<void> {
  const tab = await tx.tab.findUnique({ where: { id: tabId }, select: { kind: true } });
  if (!tab) return;
  const served =
    tab.kind === "TABLE" &&
    (
      await tx.orderItem.findMany({ where: { order: { tabId, cancelledAt: null } }, select: mealSelect })
    ).some(isMeal);
  await repriceServed(tx, tabId, served);
}

async function repriceServed(tx: Tx, tabId: string, atTable: boolean) {
  const items = await tx.orderItem.findMany({
    where: {
      order: { tabId, cancelledAt: null },
      productId: { not: null },
      priceOverridden: false,
      paidQuantity: 0,
    },
    select: {
      id: true,
      orderId: true,
      quantity: true,
      unitPriceCents: true,
      halfProductId: true,
      family: true,
      product: { select: { priceCents: true, takeawayPriceCents: true } },
      variant: { select: { priceCents: true, takeawayPriceCents: true } },
      modifiers: { select: { quantity: true, unitPriceCents: true } },
    },
  });
  const halfIds = [...new Set(items.flatMap((i) => (i.halfProductId ? [i.halfProductId] : [])))];
  const halves = new Map(
    (halfIds.length
      ? await tx.product.findMany({
          where: { id: { in: halfIds } },
          select: {
            id: true,
            priceCents: true,
            takeawayPriceCents: true,
            variants: { select: { priceCents: true, takeawayPriceCents: true, isDefault: true } },
          },
        })
      : []
    ).map((p) => [p.id, p]),
  );
  const changed = new Set<string>();
  for (const i of items) {
    const main = i.variant ?? i.product;
    if (!main) continue;
    const half = i.halfProductId ? halves.get(i.halfProductId) : null;
    // The other half left the menu: the price stays as it was.
    if (i.halfProductId && !half) continue;
    const extras = i.modifiers.reduce((s, m) => s + m.unitPriceCents * m.quantity, 0);
    const unit =
      pizzaPriceCents(
        servedPriceCents(main, atTable),
        half ? defaultServedCents(half, atTable) : null,
        i.family,
      ) + extras;
    if (unit === i.unitPriceCents) continue;
    await tx.orderItem.update({
      where: { id: i.id },
      data: { unitPriceCents: unit, lineTotalCents: unit * i.quantity },
    });
    changed.add(i.orderId);
  }
  if (changed.size === 0) return;
  const config = await loadRestaurantConfig();
  const orders = await tx.order.findMany({
    where: { id: { in: [...changed] } },
    select: { id: true, serviceFeeCents: true },
  });
  for (const o of orders) await retotalOrder(tx, o.id, o.serviceFeeCents, config.deliveryFeeVatRateBps);
}

/** Totals of a comanda after its lines changed (VAT included, coperto kept). */
async function retotalOrder(tx: Tx, orderId: string, serviceFeeCents: number, deliveryVatRateBps: number) {
  const items = await tx.orderItem.findMany({
    where: { orderId },
    select: { lineTotalCents: true, vatRateBps: true },
  });
  const totals = computeTotals({
    lines: items.map((i) => ({
      lineTotalCents: i.lineTotalCents,
      vatRateBps: i.vatRateBps,
      discountEligible: false,
    })),
    itemsDiscountCents: 0,
    deliveryFeeCents: 0,
    deliveryDiscountCents: 0,
    deliveryVatRateBps,
    serviceFeeCents,
    serviceFeeVatRateBps: COVER_VAT_BPS,
    tipCents: 0,
  });
  await tx.order.update({
    where: { id: orderId },
    data: {
      subtotalCents: totals.subtotalCents,
      taxCents: totals.taxCents,
      totalCents: totals.totalCents,
      vatBreakdown: totals.vatBreakdown as unknown as Prisma.InputJsonValue,
    },
  });
  await tx.payment.updateMany({
    where: { orderId, provider: "CASH", status: "PENDING" },
    data: { amountCents: totals.totalCents },
  });
}

/**
 * Paid (cash, card or both): the table is free again. Its comande still on the board are marked
 * served (a takeaway: handed over).
 */
export async function closeTab(tabId: string, payment: TabCloseInput, actor: Viewer): Promise<TabDetailDTO> {
  const orders = await db.$transaction(async (tx) => {
    const tab = await lockOpenTab(tx, tabId);
    const [totals, prepaid] = await Promise.all([
      tx.order.aggregate({ where: { tabId, cancelledAt: null }, _sum: { totalCents: true } }),
      tx.tabPayment.aggregate({ where: { tabId }, _sum: { cashCents: true, cardCents: true } }),
    ]);
    const paidBefore = (prepaid._sum.cashCents ?? 0) + (prepaid._sum.cardCents ?? 0);
    // What is left to collect: some may have paid their part already.
    const totalCents = Math.max(0, (totals._sum.totalCents ?? 0) - paidBefore);
    const cash =
      payment.method === "CASH"
        ? totalCents
        : payment.method === "CARD"
          ? 0
          : Math.min(payment.cashCents, totalCents);
    if (payment.method === "SPLIT" && payment.cashCents >= totalCents)
      throw new AppError("VALIDATION_FAILED", "In contanti c'è già tutto il conto: scegli «Contanti».", {
        fieldErrors: { cashCents: ["Meno del totale del conto."] },
      });
    await tx.tab.update({
      where: { id: tabId },
      data: {
        closedAt: new Date(),
        closedById: actor.userId,
        closedByName: actor.name,
        paidCashCents: cash,
        paidCardCents: totalCents - cash,
      },
    });
    // Paid all by card: the comande say so too (both ways: a table reopened and paid differently).
    if (payment.method !== "SPLIT")
      await tx.payment.updateMany({
        where: { order: { tabId }, provider: { in: ["CASH", "POS"] } },
        data:
          payment.method === "CARD"
            ? { provider: "POS", method: "POS_ON_DELIVERY" }
            : { provider: "CASH", method: "CASH_ON_DELIVERY" },
      });
    const open = await tx.order.findMany({
      where: { tabId, cancelledAt: null, deliveredAt: null },
      select: { id: true },
    });
    await audit(
      {
        actor,
        action: "tab.closed",
        entityType: "Tab",
        entityId: tabId,
        after: {
          kind: tab.kind,
          tableName: tab.tableName,
          customerName: tab.customerName,
          totalCents,
          paidBefore,
          cashCents: cash,
          cardCents: totalCents - cash,
        },
      },
      tx,
    );
    return open;
  });
  for (const o of orders) {
    await runOrderCommand(
      o.id,
      { type: "DELIVER" },
      { actor: "staff", userId: actor.userId, role: actor.role, quiet: true, note: "Conto chiuso" },
    ).catch(() => null);
  }
  await announce(tabId);
  return getTab(tabId);
}

/** A table closed by mistake opens again (if nobody has sat there in the meantime). */
export async function reopenTab(tabId: string, actor: Viewer): Promise<TabDetailDTO> {
  await db.$transaction(async (tx) => {
    const tab = await lockTab(tx, tabId);
    if (!tab) throw new AppError("NOT_FOUND", "Conto non trovato.");
    if (!tab.closedAt) return;
    if (tab.tableId) {
      const busy = await tx.tab.findFirst({
        where: { tableId: tab.tableId, closedAt: null },
        select: { id: true },
      });
      if (busy)
        throw new AppError("CONFLICT", `Il ${tab.tableName ?? "tavolo"} ha già un altro conto aperto.`);
    }
    await tx.tab.update({
      where: { id: tabId },
      data: {
        closedAt: null,
        closedById: null,
        closedByName: null,
        paidCashCents: null,
        paidCardCents: null,
      },
    });
    await audit({ actor, action: "tab.reopened", entityType: "Tab", entityId: tabId }, tx);
  });
  await announce(tabId);
  return getTab(tabId);
}
