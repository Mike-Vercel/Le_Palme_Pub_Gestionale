import "server-only";
import { computeTotals, tableDisplayName } from "@lepalme/domain";
import type { OpenTabDTO, OrderStatus, TabDetailDTO } from "@lepalme/types";
import type { TabCloseInput } from "@lepalme/validation";
import type { Viewer } from "../../auth/session";
import { audit } from "../../audit";
import { db, type Prisma } from "../../db";
import { AppError } from "../../errors";
import { publish } from "../../realtime/bus";
import { nudgeAgents, queueTabMoved } from "../printing/queue";
import { loadRestaurantConfig } from "../restaurant";
import { runOrderCommand } from "./commands";
import { REMOVED_GROUP } from "./staff-extras";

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
    select: { displayNumber: true, cancelledAt: true, totalCents: true, placedAt: true },
  },
} satisfies Prisma.TabSelect;

type TabSummaryRow = Prisma.TabGetPayload<{ select: typeof summarySelect }>;

/** "Sala 1 · Tavolo 5", "Asporto · Rossi", or "Asporto LP1012" when there is no name. */
export function tabLabel(
  tab: Pick<TabSummaryRow, "kind" | "tableName" | "customerName">,
  firstNumber: string | null,
): string {
  if (tab.kind === "TABLE") return tab.tableName ?? "Tavolo";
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
    comande: active.length,
    totalCents: active.reduce((s, o) => s + o.totalCents, 0),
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
                lineTotalCents: true,
                modifiers: { select: { name: true, quantity: true, groupName: true } },
              },
            },
          },
        },
      },
    }),
    loadRestaurantConfig(),
  ]);
  if (!tab) throw new AppError("NOT_FOUND", "Conto non trovato.");
  return {
    ...toSummary(tab),
    closedAt: tab.closedAt?.toISOString() ?? null,
    closedByName: tab.closedByName,
    paidCashCents: tab.paidCashCents,
    paidCardCents: tab.paidCardCents,
    coverChargeCents: config.coverChargeCents,
    orders: tab.orders.map((o) => ({
      id: o.id,
      number: o.displayNumber,
      sequence: o.tabSequence ?? 1,
      placedAt: o.placedAt.toISOString(),
      takenByName: o.takenByName,
      status: orderStatus(o),
      cancelled: !!o.cancelledAt,
      notes: o.kitchenNotes,
      subtotalCents: o.subtotalCents,
      serviceFeeCents: o.serviceFeeCents,
      totalCents: o.totalCents,
      items: o.items.map((i) => ({
        id: i.id,
        quantity: i.quantity,
        name: i.name,
        variant: i.variantName,
        modifiers: i.modifiers.map((m) => ({
          name: m.name,
          quantity: m.quantity,
          removed: m.groupName === REMOVED_GROUP,
        })),
        notes: i.notes,
        lineTotalCents: i.lineTotalCents,
      })),
    })),
  };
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
      await chargeCovers(tx, tabId, covers);
    } else {
      if (tab.kind === "TAKEAWAY") throw new AppError("VALIDATION_FAILED", "È già un asporto.");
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
 * Paid (cash, card or both): the table is free again. Its comande still on the board are marked
 * served (a takeaway: handed over).
 */
export async function closeTab(tabId: string, payment: TabCloseInput, actor: Viewer): Promise<TabDetailDTO> {
  const orders = await db.$transaction(async (tx) => {
    const tab = await lockOpenTab(tx, tabId);
    const totals = await tx.order.aggregate({
      where: { tabId, cancelledAt: null },
      _sum: { totalCents: true },
    });
    const totalCents = totals._sum.totalCents ?? 0;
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
