import "server-only";
import {
  computeTotals,
  defaultServedCents,
  formatOrderNumber,
  isMealSection,
  offHalfName,
  pizzaName,
  pizzaPriceCents,
  pizzaVariant,
  servedPriceCents,
  tableDisplayName,
} from "@lepalme/domain";
import type { StaffMenuDTO, StaffMenuProductDTO, StaffOrderResultDTO } from "@lepalme/types";
import type { StaffOrderInput, staffMenuProductInput } from "@lepalme/validation";
import type { z } from "zod";
import { audit } from "../../audit";
import type { Viewer } from "../../auth/session";
import { db, Prisma } from "../../db";
import { AppError } from "../../errors";
import { newPublicId } from "../../ids";
import { logger } from "../../logger";
import { catalogChanged, uniqueSlug } from "../admin/catalog";
import { listRooms } from "../admin/tables";
import { nudgeAgents, queueReplacedLines } from "../printing/queue";
import { loadRestaurantConfig } from "../restaurant";
import { runOrderCommand } from "./commands";
import { ADDED_GROUP, REMOVED_GROUP } from "./staff-extras";
import {
  chargeCovers,
  COVER_VAT_BPS,
  listOpenTabs,
  lockTab,
  repriceTab,
  tabLabel,
  tabUpdated,
  takeTabLines,
  UNNAMED_TAKEAWAY,
} from "./tabs";

/**
 * "Nuova comanda": orders taken by the staff on their phones, at a table or for takeaway. Priced on
 * the current menu (no coupons, no opening hours: whoever takes it is in the pub), accepted at once
 * and sent to the printers of the stations that prepare it. Paid at the till.
 */

const available = (p: { isAvailable: boolean; unavailableUntil: Date | null }, now: Date) =>
  p.isAvailable || (p.unavailableUntil !== null && p.unavailableUntil <= now);

const staffProductInclude = {
  variants: { orderBy: [{ isDefault: "desc" }, { position: "asc" }] },
  modifierGroups: {
    where: { group: { isActive: true } },
    orderBy: { position: "asc" },
    include: { group: { include: { modifiers: { orderBy: { position: "asc" } } } } },
  },
} satisfies Prisma.ProductInclude;

function toStaffProduct(
  p: Prisma.ProductGetPayload<{ include: typeof staffProductInclude }>,
  now: Date,
  barGroups: ReadonlySet<string> = new Set(),
): StaffMenuProductDTO {
  return {
    id: p.id,
    name: p.name,
    description: p.description,
    priceCents: p.variants[0]?.priceCents ?? p.priceCents,
    takeawayPriceCents: p.variants.length ? null : p.takeawayPriceCents,
    variants: p.variants.map((v) => ({
      id: v.id,
      name: v.name,
      priceCents: v.priceCents,
      takeawayPriceCents: v.takeawayPriceCents,
      isAvailable: v.isAvailable,
    })),
    ingredients: p.ingredients,
    options: p.modifierGroups
      .filter(({ group }) => group.modifiers.length > 0)
      .map(({ group }) => ({
        id: group.id,
        name: group.name,
        minSelect: group.minSelect,
        maxSelect: group.maxSelect,
        bar: barGroups.has(group.id),
        options: group.modifiers.map((m) => ({
          id: m.id,
          name: m.name,
          priceCents: m.priceDeltaCents,
          isAvailable: m.isAvailable,
        })),
      })),
    tags: p.tags,
    isAvailable: available(p, now),
  };
}

/** The usual toppings on a pizza, before the comande teach others. */
const PIZZA_TOPPINGS = [
  "Salame piccante",
  "Prosciutto crudo",
  "Prosciutto cotto",
  "Mortadella",
  "Bresaola",
  "Bufala",
  "Rucola",
  "Scaglie di grana",
  "Alici",
  "Patatine",
  "Speck",
  "Salsiccia",
  "Wurstel",
  "Funghi",
  "Tonno",
];

/**
 * "Aggiunte" to offer on a pizza: what the waiters wrote on pizzas (the latest 1000), most used
 * first at its last price, then the usual toppings not used yet. Free choices ("Rosso") are not
 * additions.
 */
async function pizzaExtras(): Promise<StaffMenuDTO["pizzaExtras"]> {
  const pizza = { contains: "pizz", mode: "insensitive" } as const;
  const used = await db.orderItemModifier.findMany({
    where: {
      groupName: ADDED_GROUP,
      unitPriceCents: { gt: 0 },
      orderItem: { product: { category: { OR: [{ ticketSection: pizza }, { name: pizza }] } } },
    },
    orderBy: { id: "desc" },
    take: 1000,
    select: { name: true, unitPriceCents: true },
  });
  const seen = new Map<string, { name: string; priceCents: number; count: number }>();
  for (const m of used) {
    // On a familiare "Patatine · metà Margherita" is still "Patatine".
    const name = offHalfName(m.name);
    const key = name.toLowerCase();
    const known = seen.get(key);
    // Newest first: the first one seen has the latest name and price.
    if (known) known.count++;
    else seen.set(key, { name, priceCents: m.unitPriceCents, count: 1 });
  }
  const learned = [...seen.values()].sort((a, b) => b.count - a.count);
  return [
    ...learned.map(({ name, priceCents }) => ({ name, priceCents })),
    ...PIZZA_TOPPINGS.filter((t) => !seen.has(t.toLowerCase())).map((name) => ({ name, priceCents: null })),
  ];
}

export async function staffMenu(): Promise<StaffMenuDTO> {
  const now = new Date();
  const [categories, rooms, settings, openTabs, extras] = await Promise.all([
    db.category.findMany({
      where: { isVisible: true },
      orderBy: [{ position: "asc" }, { name: "asc" }],
      include: {
        products: {
          where: { deletedAt: null, isVisible: true },
          orderBy: [{ position: "asc" }, { name: "asc" }],
          include: staffProductInclude,
        },
      },
    }),
    listRooms(),
    db.restaurantSettings.findUnique({ where: { id: "default" }, select: { coverChargeCents: true } }),
    listOpenTabs(),
    pizzaExtras(),
  ]);
  // Groups the drinks (or anything outside pizzas, panini, hamburger) use too: the bar's additions.
  const barGroups = new Set(
    categories
      .filter((c) => !isMealSection(c))
      .flatMap((c) => c.products.flatMap((p) => p.modifierGroups.map(({ group }) => group.id))),
  );
  return {
    categories: categories
      .filter((c) => c.products.length > 0)
      .map((c) => ({
        id: c.id,
        name: c.name,
        ticketSection: c.ticketSection?.trim() || null,
        products: c.products.map((p) => toStaffProduct(p, now, barGroups)),
      })),
    rooms: rooms
      .map((r) => ({ ...r, tables: r.tables.filter((t) => t.isActive) }))
      .filter((r) => r.tables.length > 0),
    coverChargeCents: settings?.coverChargeCents ?? 0,
    openTabs,
    pizzaExtras: extras,
  };
}

/**
 * "Aggiungi al menu" while taking a comanda: the product is created at the end of its section, at the
 * price given, and can be ordered at once. Photo, description and allergens are added from Menu.
 */
export async function addToStaffMenu(
  input: z.output<typeof staffMenuProductInput>,
  viewer: Viewer,
): Promise<{ categoryId: string; product: StaffMenuProductDTO }> {
  const product = await db.$transaction(async (tx) => {
    const category = await tx.category.findUnique({
      where: { id: input.categoryId },
      select: {
        id: true,
        name: true,
        products: {
          where: { deletedAt: null },
          orderBy: { position: "asc" },
          take: 1,
          select: {
            vatRateBps: true,
            // Its optional choices (the bar additions on a drink) go on the new one too.
            modifierGroups: {
              where: { group: { minSelect: 0 } },
              orderBy: { position: "asc" },
              select: { groupId: true },
            },
          },
        },
      },
    });
    if (!category)
      throw new AppError("VALIDATION_FAILED", "Sezione del menu non trovata: ricarica la pagina.", {
        fieldErrors: { categoryId: ["Sezione non trovata."] },
      });
    const twin = await tx.product.findFirst({
      where: { deletedAt: null, name: { equals: input.name, mode: "insensitive" } },
      select: { name: true, isVisible: true, category: { select: { name: true } } },
    });
    if (twin)
      throw new AppError(
        "CONFLICT",
        twin.isVisible
          ? `«${twin.name}» c'è già nel menu (${twin.category.name}).`
          : `«${twin.name}» c'è già ma è nascosto: rendilo visibile da Menu.`,
      );
    const last = await tx.product.aggregate({ where: { categoryId: category.id }, _max: { position: true } });
    const created = await tx.product.create({
      data: {
        categoryId: category.id,
        name: input.name,
        slug: await uniqueSlug(tx, input.name),
        priceCents: input.priceCents,
        vatRateBps: category.products[0]?.vatRateBps ?? FREE_LINE_VAT_BPS,
        position: (last._max.position ?? -1) + 1,
        modifierGroups: {
          create: (category.products[0]?.modifierGroups ?? []).map((g, position) => ({
            groupId: g.groupId,
            position,
          })),
        },
      },
      include: staffProductInclude,
    });
    await audit(
      {
        actor: viewer,
        action: "product.created",
        entityType: "Product",
        entityId: created.id,
        after: {
          name: created.name,
          priceCents: created.priceCents,
          category: category.name,
          from: "comanda",
        },
      },
      tx,
    );
    return created;
  });
  await catalogChanged();
  logger.info("product added from a comanda", {
    productId: product.id,
    name: product.name,
    by: viewer.userId,
  });
  return {
    categoryId: product.categoryId,
    product: toStaffProduct(product, new Date()),
  };
}

async function resultFor(orderId: string): Promise<StaffOrderResultDTO> {
  const order = await db.order.findUniqueOrThrow({
    where: { id: orderId },
    select: {
      id: true,
      displayNumber: true,
      totalCents: true,
      tabId: true,
      tabSequence: true,
      customerName: true,
      tableName: true,
      fulfillmentType: true,
      tab: {
        select: {
          kind: true,
          tableName: true,
          customerName: true,
          orders: { orderBy: { tabSequence: "asc" }, take: 1, select: { displayNumber: true } },
        },
      },
      printJobs: { select: { printerId: true } },
    },
  });
  return {
    orderId: order.id,
    number: order.displayNumber,
    totalCents: order.totalCents,
    printers: new Set(order.printJobs.map((j) => j.printerId)).size,
    tabId: order.tabId,
    tabKind: order.tab?.kind ?? null,
    sequence: order.tabSequence ?? 1,
    label: order.tab
      ? tabLabel(order.tab, order.tab.orders[0]?.displayNumber ?? null)
      : (order.tableName ?? order.customerName),
  };
}

/** VAT of a line written by hand when its section has no dish to copy it from: food and drink served. */
const FREE_LINE_VAT_BPS = 1000;

const modifiersOf = (line: StaffOrderInput["lines"][number]) => [
  ...line.removed.map((name) => ({ groupName: REMOVED_GROUP, name, quantity: 1, unitPriceCents: 0 })),
  ...line.extras.map((e) => ({
    groupName: ADDED_GROUP,
    name: e.name,
    quantity: e.quantity,
    unitPriceCents: e.priceCents,
  })),
];

/**
 * Prices the lines on the current menu (or at the price the waiter typed): to take away some drinks
 * cost less. Every problem is reported with the dish name.
 */
async function priceLines(input: StaffOrderInput, now: Date, atTable: boolean) {
  const productIds = input.lines.flatMap((l) =>
    l.productId ? [l.productId, ...(l.half ? [l.half] : [])] : [],
  );
  const categoryIds = input.lines.flatMap((l) => (!l.productId && l.categoryId ? [l.categoryId] : []));
  const [products, categories] = await Promise.all([
    db.product.findMany({
      where: { id: { in: [...new Set(productIds)] }, deletedAt: null },
      include: { variants: true, allergens: true },
    }),
    categoryIds.length
      ? db.category.findMany({
          where: { id: { in: [...new Set(categoryIds)] } },
          select: {
            id: true,
            products: { where: { deletedAt: null }, take: 1, select: { vatRateBps: true } },
          },
        })
      : [],
  ]);
  const byId = new Map(products.map((p) => [p.id, p]));
  const categoryById = new Map(categories.map((c) => [c.id, c]));
  return input.lines.map((line) => {
    const extrasCents = line.extras.reduce((s, e) => s + e.priceCents * e.quantity, 0);
    if (!line.productId) {
      // "Scrivi qui": something not on the menu, at the price the waiter typed.
      const category = line.categoryId ? categoryById.get(line.categoryId) : null;
      if (line.categoryId && !category)
        throw new AppError("VALIDATION_FAILED", `${line.name}: il reparto non c'è più, sceglilo di nuovo.`);
      const unitPriceCents = line.priceCents! + extrasCents;
      return {
        productId: null,
        variantId: null,
        categoryId: category?.id ?? null,
        name: line.name!,
        posCode: null,
        variantName: null,
        quantity: line.quantity,
        unitPriceCents,
        lineTotalCents: unitPriceCents * line.quantity,
        vatRateBps: category?.products[0]?.vatRateBps ?? FREE_LINE_VAT_BPS,
        notes: line.notes,
        asStarter: line.asStarter,
        halfProductId: null,
        family: false,
        priceOverridden: true,
        allergens: [],
        modifiers: modifiersOf(line),
      };
    }
    const p = byId.get(line.productId);
    if (!p) throw new AppError("PRODUCT_UNAVAILABLE", "Un prodotto della comanda non è più nel menu.");
    if (!available(p, now)) throw new AppError("PRODUCT_UNAVAILABLE", `${p.name} è esaurito.`);
    let variant: (typeof p.variants)[number] | null = null;
    if (p.variants.length > 0) {
      variant =
        p.variants.find((v) => v.id === line.variantId) ??
        (line.variantId ? null : (p.variants.find((v) => v.isDefault) ?? p.variants[0]!));
      if (!variant) throw new AppError("PRODUCT_UNAVAILABLE", `Scegli il formato di ${p.name}.`);
      if (!variant.isAvailable)
        throw new AppError("PRODUCT_UNAVAILABLE", `${p.name} ${variant.name} è esaurito.`);
    } else if (line.variantId) {
      throw new AppError("VALIDATION_FAILED", `${p.name} non ha formati.`);
    }
    if (line.quantity > p.maxQuantityPerLine)
      throw new AppError("VALIDATION_FAILED", `${p.name}: al massimo ${p.maxQuantityPerLine} per riga.`);
    // Pizza half and half: the other half, whole and available.
    const half = line.half ? byId.get(line.half) : null;
    if (line.half && !half)
      throw new AppError("PRODUCT_UNAVAILABLE", `${p.name}: l'altra metà non è più nel menu.`);
    if (half && !available(half, now)) throw new AppError("PRODUCT_UNAVAILABLE", `${half.name} è esaurito.`);
    // Served at the table or taken away, half and half, familiare. A price corrected by the waiter
    // replaces the menu's (the extras stay on top).
    const menuPrice = pizzaPriceCents(
      servedPriceCents(variant ?? p, atTable),
      half ? defaultServedCents(half, atTable) : null,
      line.family,
    );
    const unitPriceCents = (line.priceCents ?? menuPrice) + extrasCents;
    return {
      productId: p.id,
      variantId: variant?.id ?? null,
      categoryId: null,
      name: pizzaName(p.name, half?.name ?? null),
      posCode: p.posCode,
      variantName: pizzaVariant(variant?.name ?? null, !!half, line.family),
      quantity: line.quantity,
      unitPriceCents,
      lineTotalCents: unitPriceCents * line.quantity,
      vatRateBps: p.vatRateBps,
      notes: line.notes,
      asStarter: line.asStarter,
      halfProductId: half?.id ?? null,
      family: line.family,
      priceOverridden: line.priceCents !== null,
      allergens: [...new Set([...p.allergens, ...(half?.allergens ?? [])].map((a) => a.allergen))],
      modifiers: modifiersOf(line),
    };
  });
}

export async function placeStaffOrder(input: StaffOrderInput, viewer: Viewer): Promise<StaffOrderResultDTO> {
  const existing = await db.order.findUnique({
    where: { idempotencyKey: input.idempotencyKey },
    select: { id: true, takenById: true },
  });
  if (existing) {
    if (existing.takenById !== viewer.userId)
      throw new AppError("CONFLICT", "Richiesta duplicata non valida. Ricarica la pagina.");
    return resultFor(existing.id);
  }

  const now = new Date();
  const config = await loadRestaurantConfig();
  // An addition to an open tab takes the tab's place (table or takeaway), whatever the phone sent.
  const target = input.tabId
    ? await db.tab.findUnique({ where: { id: input.tabId }, select: { kind: true, tableId: true } })
    : null;
  if (input.tabId && !target) throw new AppError("NOT_FOUND", "Conto non trovato: ricarica la pagina.");
  const atTable = target ? target.kind === "TABLE" : input.mode === "TABLE";
  const tableId = target ? target.tableId : input.tableId;
  const table =
    atTable && tableId
      ? await db.diningTable.findUnique({ where: { id: tableId }, include: { room: true } })
      : null;
  if (atTable && !table) throw new AppError("NOT_FOUND", "Tavolo non trovato: ricarica la pagina.");
  if (table && !table.isActive && !input.tabId)
    throw new AppError("VALIDATION_FAILED", `Il tavolo ${table.label} è fuori uso.`, {
      fieldErrors: { tableId: ["Tavolo fuori uso."] },
    });
  const tableName = table ? tableDisplayName(table.room.name, table.label) : null;

  const lines = await priceLines(input, now, atTable);
  /** "Cambia": the print computers to wake for "TOLTO" tickets, the comande left empty. */
  const change = { agents: [] as string[], cancel: [] as string[] };

  const order = await db
    .$transaction(async (tx) => {
      // The tab: the one asked for, the one already open at this table, or a new one.
      let tabId = input.tabId;
      if (!tabId && atTable) {
        // Two waiters opening the same table at once: the unique index keeps one open tab.
        await tx.tab.createMany({
          data: [
            {
              kind: "TABLE",
              tableId: table!.id,
              tableName,
              // A name to remember the table by ("Rossi"), if the waiter wrote one.
              customerName: input.customerName,
              covers: input.covers ?? 0,
              openedAt: now,
              openedById: viewer.userId,
              openedByName: viewer.name,
            },
          ],
          skipDuplicates: true,
        });
        tabId = (
          await tx.tab.findFirstOrThrow({
            where: { tableId: table!.id, closedAt: null },
            select: { id: true },
          })
        ).id;
      } else if (!tabId) {
        tabId = (
          await tx.tab.create({
            data: {
              kind: "TAKEAWAY",
              customerName: input.customerName,
              customerPhone: input.customerPhone,
              pickupAt: input.pickupAt ? new Date(input.pickupAt) : null,
              openedAt: now,
              openedById: viewer.userId,
              openedByName: viewer.name,
            },
            select: { id: true },
          })
        ).id;
      }
      const tab = await lockTab(tx, tabId);
      if (!tab) throw new AppError("NOT_FOUND", "Conto non trovato: ricarica la pagina.");
      if (tab.closedAt)
        throw new AppError("CONFLICT", "Questo conto è già stato chiuso: scegli di nuovo tavolo o asporto.");
      if (atTable && input.customerName && !tab.customerName)
        await tx.tab.update({ where: { id: tab.id }, data: { customerName: input.customerName } });
      const previous = await tx.order.aggregate({ where: { tabId }, _max: { tabSequence: true } });
      const sequence = (previous._max.tabSequence ?? 0) + 1;
      // Guests: set when the table opens, changed by a later comanda only when the waiter says so.
      const covers = atTable ? (sequence === 1 ? tab.covers : (input.covers ?? tab.covers)) : 0;
      const carriesCovers = atTable && (await tx.order.count({ where: { tabId, cancelledAt: null } })) === 0;

      const totals = computeTotals({
        lines: lines.map((l) => ({
          lineTotalCents: l.lineTotalCents,
          vatRateBps: l.vatRateBps,
          discountEligible: false,
        })),
        itemsDiscountCents: 0,
        deliveryFeeCents: 0,
        deliveryDiscountCents: 0,
        deliveryVatRateBps: config.deliveryFeeVatRateBps,
        serviceFeeCents: carriesCovers ? covers * config.coverChargeCents : 0,
        serviceFeeVatRateBps: COVER_VAT_BPS,
        tipCents: 0,
      });
      const pickupAt = atTable ? null : tab.pickupAt;
      const takeawayName = tab.customerName ?? UNNAMED_TAKEAWAY;

      const [{ nextval }] = await tx.$queryRaw<[{ nextval: bigint }]>`SELECT nextval('orders_number_seq')`;
      const number = Number(nextval);
      const created = await tx.order.create({
        data: {
          publicId: newPublicId(),
          number,
          displayNumber: formatOrderNumber(config.orderNumberPrefix, number),
          status: "PENDING_PAYMENT",
          fulfillmentType: atTable ? "DINE_IN" : "PICKUP",
          // Paid at the till, in cash or by card: the cashier decides then.
          paymentMethod: "CASH_ON_DELIVERY",
          source: "staff",
          customerName: atTable ? tableName! : takeawayName,
          customerPhone: atTable ? null : tab.customerPhone,
          isScheduled: pickupAt !== null,
          scheduledFor: pickupAt,
          kitchenNotes: input.notes,
          tableId: table?.id ?? null,
          tableName,
          covers: atTable ? covers : null,
          takenById: viewer.userId,
          takenByName: viewer.name,
          tabId,
          tabSequence: sequence,
          subtotalCents: totals.subtotalCents,
          discountCents: 0,
          deliveryFeeCents: 0,
          serviceFeeCents: totals.serviceFeeCents,
          tipCents: 0,
          taxCents: totals.taxCents,
          totalCents: totals.totalCents,
          vatBreakdown: totals.vatBreakdown as unknown as Prisma.InputJsonValue,
          placedAt: now,
          idempotencyKey: input.idempotencyKey,
          items: {
            create: lines.map(({ modifiers, ...l }, position) => ({
              ...l,
              position,
              modifiers: { create: modifiers },
            })),
          },
          statusHistory: {
            create: {
              status: "PENDING_PAYMENT",
              command: "PLACE",
              actorType: "staff",
              actorUserId: viewer.userId,
              note: `${sequence > 1 ? "Aggiunta" : "Comanda"} ${atTable ? `al ${tableName}` : "da asporto"}`,
            },
          },
          payments: {
            create: {
              provider: "CASH",
              method: "CASH_ON_DELIVERY",
              amountCents: totals.totalCents,
              idempotencyKey: `pay_${input.idempotencyKey}`,
            },
          },
        },
      });
      // "Cambia" (a Margherita that becomes a Diavola): the old lines leave the bill; the stations
      // that made them read "NON FARE PIÙ" on this comanda, or get a "TOLTO" if it is not theirs.
      if (input.replaces.length) {
        const { sources, log } = await takeTabLines(
          tx,
          tab.id,
          input.replaces,
          config.deliveryFeeVatRateBps,
          "cambiare",
        );
        change.agents = await queueReplacedLines(tx, created.id, sources);
        change.cancel = sources.filter((s) => s.emptied).map((s) => s.orderId);
        await audit(
          {
            actor: viewer,
            action: "tab.lines_changed",
            entityType: "Tab",
            entityId: tab.id,
            after: { lines: log, into: created.displayNumber },
          },
          tx,
        );
      }
      // Drinks are "servito" only at a table with a pizza or a panino: the first one makes the drinks
      // already on the bill (and in this comanda) cost so; without, they keep the lower price.
      await repriceTab(tx, tab.id);
      if (atTable && covers !== tab.covers) {
        await tx.tab.update({ where: { id: tab.id }, data: { covers } });
        await chargeCovers(tx, tab.id, covers);
      }
      return created;
    })
    .catch((error: unknown) => {
      // Two identical submissions raced: the other one created it.
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return null;
      throw error;
    });

  if (!order) {
    const winner = await db.order.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
      select: { id: true },
    });
    if (!winner) throw new AppError("CONFLICT", "Comanda in elaborazione, riprova tra un istante.");
    return resultFor(winner.id);
  }

  logger.info("staff order placed", {
    orderId: order.id,
    number: order.displayNumber,
    total: order.totalCents,
    table: tableName,
    tab: order.tabId,
    sequence: order.tabSequence,
  });

  // Whoever took it accepts it: it goes straight into preparation and to the printers.
  const ctx = { actor: "staff" as const, userId: viewer.userId, role: viewer.role };
  await runOrderCommand(order.id, { type: "RECEIVE" }, { actor: "system", userId: null });
  await runOrderCommand(
    order.id,
    { type: "CONFIRM", prepMinutes: config.defaultPrepMinutes },
    { ...ctx, quiet: true, note: "Comanda presa dal personale" },
  );
  // A comanda the change left with nothing goes, without "ORDINE ANNULLATO": the new one says it.
  for (const id of change.cancel)
    await runOrderCommand(
      id,
      { type: "CANCEL", reason: `Cambiato con la comanda ${order.displayNumber}` },
      { ...ctx, quiet: true, noTickets: true, note: `Cambiato con la comanda ${order.displayNumber}` },
    );
  if (change.agents.length) await nudgeAgents(change.agents, order.id);
  if (order.tabId) await tabUpdated(order.tabId);
  return resultFor(order.id);
}
