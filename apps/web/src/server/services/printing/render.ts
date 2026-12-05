import "server-only";
import {
  CODE_PAGES,
  cancellationTicket,
  columnsFor,
  dayCloseTicket,
  movedTicket,
  orderTicket,
  printerModel,
  removedTicket,
  renderEscPos,
  renderFpMate,
  renderText,
  testTicket,
  type CodePage,
  type DayCloseTicketReport,
  mergeTicketOrders,
  type TicketDocument,
  type TicketItem,
  type TicketOrder,
} from "@lepalme/printing";
import type { Printer, PrintJobKind, Prisma } from "@lepalme/db";
import { db } from "../../db";
import { halvesLine, shownLine } from "../orders/staff-extras";
import { getRestaurantConfig } from "../restaurant";
import { readMerged, readReplaced } from "./queue";

/** Paper and character settings of a printer (model defaults unless overridden). */
export function printerProfile(p: Pick<Printer, "model" | "paperWidthMm" | "columns" | "codePage">) {
  const model = printerModel(p.model);
  const codePage = (p.codePage ?? model.defaults.codePage) as CodePage;
  return {
    model,
    columns: columnsFor(model, p.paperWidthMm, p.columns),
    codePage,
    codePageLabel: CODE_PAGES.find((c) => c.id === codePage)?.label ?? codePage,
  };
}

export function connectionLabel(p: Pick<Printer, "transport" | "host" | "port" | "target">): string {
  if (p.transport === "tcp") return `${p.host ?? "?"}:${p.port}`;
  if (p.transport === "windows-share") return `Windows: ${p.target ?? "?"}`;
  if (p.transport === "fpmate") return `${p.host ?? "?"} (fiscale)`;
  return p.target ?? "?";
}

/** Heading of the dishes asked "come antipasto". */
const STARTERS = "ANTIPASTI";

/** What a ticket needs of an order line. */
export const ticketItemInclude = {
  modifiers: true,
  product: {
    select: {
      categoryId: true,
      category: { select: { name: true, position: true, ticketSection: true } },
    },
  },
  // A line written by hand goes with a section of its own.
  category: { select: { name: true, position: true, ticketSection: true } },
} satisfies Prisma.OrderItemInclude;

type TicketItemRow = Prisma.OrderItemGetPayload<{ include: typeof ticketItemInclude }>;

/** An order line as the ticket prints it (`quantity`: how many, e.g. only those taken off). */
export function toTicketItem(i: TicketItemRow, quantity = i.quantity): TicketItem {
  const category = i.product?.category ?? i.category;
  // "Cuddiruni rosso", not "Cuddiruni (Rosso o Bianco)" with "+ Rosso" under it.
  const shown = shownLine(i.name, i.modifiers);
  // Half and half: "1/2 Capricciosa (- OLIVE)" over "1/2 Cuddiruni bianco (+ Carciofi)".
  const halves = i.halfProductId ? halvesLine(i.name, i.modifiers) : null;
  // The kind of pizza comes first ("FAMILIARE Margherita", "FAMILIARE -> 1/2 …"): the format line
  // under it keeps only what the name does not say already.
  const variant =
    i.variantName && (i.family || halves)
      ? i.variantName
          .split(" · ")
          .filter((p) => !(i.family && /^familiare$/i.test(p)) && !(halves && /^metà e metà$/i.test(p)))
          .join(" · ") || null
      : i.variantName;
  return {
    quantity,
    name: halves ? shown.name : i.family ? `FAMILIARE ${shown.name}` : shown.name,
    code: i.posCode,
    variant,
    modifiers: halves?.modifiers ?? shown.modifiers,
    halves: halves?.halves ?? null,
    family: i.family,
    notes: i.notes,
    unitPriceCents: i.unitPriceCents,
    lineTotalCents: i.unitPriceCents * quantity,
    categoryId: i.product?.categoryId ?? i.categoryId,
    // "Come antipasto": with the antipasti, at the top of the ticket.
    section: i.asStarter
      ? { name: STARTERS, position: -1 }
      : category
        ? { name: category.ticketSection?.trim() || category.name, position: category.position }
        : null,
  };
}

const orderInclude = {
  items: { orderBy: { position: "asc" }, include: ticketItemInclude },
  tab: {
    select: {
      kind: true,
      customerName: true,
      orders: {
        where: { cancelledAt: null },
        orderBy: { tabSequence: "asc" },
        select: { displayNumber: true, tabSequence: true, totalCents: true },
      },
    },
  },
  statusHistory: {
    where: { command: { in: ["REJECT", "CANCEL"] } },
    orderBy: { createdAt: "desc" },
    take: 1,
    select: { note: true },
  },
} satisfies Prisma.OrderInclude;

type LoadedOrder = NonNullable<Awaited<ReturnType<typeof loadOrder>>>;

function loadOrder(orderId: string) {
  return db.order.findUnique({ where: { id: orderId }, include: orderInclude });
}

function toTicketOrder(o: LoadedOrder): TicketOrder {
  const street = [o.addressStreet, o.addressStreetNumber].filter(Boolean).join(" ");
  const city = [o.addressPostalCode, o.addressCity, o.addressProvince].filter(Boolean).join(" ");
  const address = o.addressFormatted ?? ([street, city].filter(Boolean).join(", ") || null);
  const details = [
    o.staircase && `Scala ${o.staircase}`,
    o.floor && `Piano ${o.floor}`,
    o.apartment && `Int. ${o.apartment}`,
    o.intercom && `Citofono: ${o.intercom}`,
  ].filter(Boolean);
  return {
    number: o.displayNumber,
    fulfillment: o.fulfillmentType,
    staff: o.source === "staff",
    tableName: o.tableName,
    covers: o.covers,
    takenBy: o.takenByName,
    sequence: o.tabSequence,
    // What the table has spent up to this comanda (a reprint of an early one shows less).
    tabTotalCents:
      o.tab && o.tab.orders.length > 1
        ? o.tab.orders
            .filter((t) => (t.tabSequence ?? 0) <= (o.tabSequence ?? 0))
            .reduce((sum, t) => sum + t.totalCents, 0)
        : null,
    placedAt: o.placedAt,
    confirmedAt: o.confirmedAt,
    // Scheduled orders show their scheduled time instead; a table is served as soon as it is ready.
    readyBy:
      o.confirmedAt && o.prepMinutes && !o.isScheduled && o.fulfillmentType !== "DINE_IN"
        ? new Date(o.confirmedAt.getTime() + o.prepMinutes * 60_000)
        : null,
    scheduledFor: o.isScheduled ? o.scheduledFor : null,
    // A takeaway may have no name: the tab knows (the order keeps "Asporto" for the lists).
    customerName: o.tab?.kind === "TAKEAWAY" ? (o.tab.customerName ?? "") : o.customerName,
    customerPhone: o.customerPhone,
    address,
    addressDetails: details.length ? details.join(" · ") : null,
    riderNotes: o.riderNotes,
    kitchenNotes: o.kitchenNotes,
    items: o.items.map((i) => ({ ...toTicketItem(i), lineTotalCents: i.lineTotalCents })),
    paymentMethod: o.paymentMethod,
    toCollectCents: o.paymentMethod === "ONLINE" ? null : o.totalCents,
    subtotalCents: o.subtotalCents,
    discountCents: o.discountCents,
    couponCode: o.couponCode,
    deliveryFeeCents: o.deliveryFeeCents,
    serviceFeeCents: o.serviceFeeCents,
    tipCents: o.tipCents,
    totalCents: o.totalCents,
  };
}

/** The ticket a job prints on its printer; null when the printer has nothing of the order. */
export async function ticketFor(
  job: { kind: PrintJobKind; orderId: string | null; detail?: string | null },
  printer: Printer,
  now = new Date(),
): Promise<TicketDocument | null> {
  const config = await getRestaurantConfig();
  const profile = printerProfile(printer);
  if (job.kind === "TEST") {
    return testTicket({
      restaurantName: config.name,
      printerName: printer.name,
      modelName: `${profile.model.brand} ${profile.model.name}`,
      connection: connectionLabel(printer),
      columns: profile.columns,
      codePageLabel: profile.codePageLabel.split(" ")[0]!,
      timeZone: config.timezone,
      printedAt: now,
    });
  }
  if (job.kind === "DAY_CLOSE") {
    const [id, copy] = (job.detail ?? "").split(":");
    const close = id ? await db.dayClose.findUnique({ where: { id } }) : null;
    if (!close) return null;
    return dayCloseTicket(
      close.report as unknown as DayCloseTicketReport,
      {
        number: close.number,
        closedByName: close.closedByName,
        automatic: !close.closedById,
        reprint: copy === "copia",
      },
      { restaurantName: config.name, timeZone: config.timezone, printedAt: now },
    );
  }
  if (!job.orderId) return null;
  const ctx = {
    restaurantName: config.name,
    station: printer.name,
    showPrices: printer.showPrices,
    categoryIds: printer.categoryIds.length ? printer.categoryIds : null,
    sides: printer.sideCategoryIds.length
      ? { categoryIds: printer.sideCategoryIds, withCategoryIds: printer.sideWithCategoryIds }
      : null,
    timeZone: config.timezone,
    printedAt: now,
    reprint: job.kind === "ORDER_REPRINT",
  };
  // "Ristampa" with "Unisci": several comande on one ticket (those cancelled since are left out).
  const merged = job.kind === "ORDER_REPRINT" ? readMerged(job.detail) : null;
  if (merged) {
    const orders = (await Promise.all(merged.map(loadOrder))).filter(
      (o): o is LoadedOrder => !!o && !o.cancelledAt,
    );
    if (orders.length === 0) return null;
    return orderTicket(mergeTicketOrders(orders.map(toTicketOrder)), {
      ...ctx,
      merged: orders.map((o) => o.displayNumber),
    });
  }
  const order = await loadOrder(job.orderId);
  if (!order) return null;
  const ticket = toTicketOrder(order);
  if (job.kind === "ORDER_CANCELLED") {
    return cancellationTicket(ticket, ctx, order.cancellationReason ?? order.statusHistory[0]?.note ?? null);
  }
  if (job.kind === "TAB_MOVED") {
    const numbers = order.tab?.orders.map((t) => t.displayNumber) ?? [order.displayNumber];
    return movedTicket(ticket, numbers, job.detail ?? "?", ctx);
  }
  if (job.kind === "ITEMS_REMOVED") {
    // The lines this station makes were chosen when the ticket was queued.
    let removed: TicketItem[] = [];
    try {
      removed = JSON.parse(job.detail ?? "[]") as TicketItem[];
    } catch {
      return null;
    }
    return removedTicket(ticket, removed, { ...ctx, categoryIds: null });
  }
  // "Cambia": what this station made of the lines replaced, if it had printed them, and the whole
  // corrected order in place of the comande it had printed.
  const change = readReplaced(order.replaced);
  const mine = change?.stations.find((s) => s.printerId === printer.id);
  return orderTicket(ticket, {
    ...ctx,
    replaced: mine?.items.length
      ? { from: mine.from ?? change!.from, items: mine.items, kept: mine.kept ?? null }
      : null,
  });
}

/** Printer bytes (base64) for a job, or null when there is nothing to print on that printer. */
export async function renderJob(
  job: { kind: PrintJobKind; orderId: string | null; copies: number; detail?: string | null },
  printer: Printer,
): Promise<string | null> {
  const doc = await ticketFor(job, printer);
  if (!doc) return null;
  const profile = printerProfile(printer);
  const copies = job.kind === "ORDER_AUTO" || job.kind === "ORDER_REPRINT" ? job.copies : 1;
  if (profile.model.format === "fpmate") {
    const json = renderFpMate(doc, { columns: profile.columns, codePage: profile.codePage }, copies);
    return Buffer.from(json, "utf8").toString("base64");
  }
  const bytes = renderEscPos(
    doc,
    { columns: profile.columns, codePage: profile.codePage, ...profile.model.capabilities },
    copies,
  );
  return Buffer.from(bytes).toString("base64");
}

/** Plain-text preview of what a printer prints for an order (or its test page). */
export async function previewText(printer: Printer, orderId: string | null) {
  const job = { kind: (orderId ? "ORDER_AUTO" : "TEST") as PrintJobKind, orderId };
  const doc = await ticketFor(job, printer);
  const profile = printerProfile(printer);
  return {
    text: doc
      ? renderText(doc, {
          columns: profile.columns,
          codePage: profile.codePage,
          bigText: profile.model.capabilities.bigText,
        })
      : "",
    columns: profile.columns,
  };
}
