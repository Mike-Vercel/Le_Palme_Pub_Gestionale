import { z } from "zod";
import {
  cents,
  email,
  fulfillmentType,
  hhmm,
  orderFulfillmentType,
  isoDateTime,
  latLng,
  optionalText,
  personName,
  phone,
  uuid,
} from "./common";

const allergen = z.enum([
  "GLUTEN",
  "CRUSTACEANS",
  "EGGS",
  "FISH",
  "PEANUTS",
  "SOYBEANS",
  "MILK",
  "NUTS",
  "CELERY",
  "MUSTARD",
  "SESAME",
  "SULPHITES",
  "LUPIN",
  "MOLLUSCS",
]);
const productTag = z.enum([
  "VEGETARIAN",
  "VEGAN",
  "SPICY",
  "NEW",
  "BESTSELLER",
  "CONTAINS_COLOURANTS",
  "ALCOHOLIC",
]);

/* ---------------------------------------------------------------- orders */

export const orderCommandRequest = z.discriminatedUnion("command", [
  z.object({ command: z.literal("CONFIRM"), prepMinutes: z.number().int().min(1).max(240) }),
  z.object({ command: z.literal("REJECT"), reason: z.string().trim().min(3).max(300) }),
  z.object({ command: z.literal("START_PREPARING") }),
  z.object({ command: z.literal("MARK_READY") }),
  z.object({ command: z.literal("ASSIGN_RIDER"), riderId: uuid }),
  z.object({ command: z.literal("UNASSIGN_RIDER") }),
  z.object({ command: z.literal("PICK_UP") }),
  z.object({ command: z.literal("DELIVER") }),
  z.object({ command: z.literal("CANCEL"), reason: z.string().trim().min(3).max(300) }),
  z.object({ command: z.literal("UPDATE_PREP_TIME"), prepMinutes: z.number().int().min(1).max(240) }),
]);
export type OrderCommandRequest = z.infer<typeof orderCommandRequest>;

export const refundRequest = z.object({
  idempotencyKey: uuid,
  amountCents: cents.min(1),
  reason: z.string().trim().min(3).max(300),
});

export const adminOrdersQuery = z.object({
  status: z.string().max(200).optional(),
  fulfillmentType: orderFulfillmentType.optional(),
  q: z.string().trim().max(80).optional(),
  from: isoDateTime.optional(),
  to: isoDateTime.optional(),
  cursor: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

/* ---------------------------------------------------------------- catalog */

const timeOfDay = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, { error: "Orario non valido (es. 18:30)." })
  .nullable()
  .default(null);

export const categoryInput = z
  .object({
    name: z.string().trim().min(2).max(60),
    description: optionalText(300),
    isVisible: z.boolean().default(true),
    coverImageId: uuid.nullable().default(null),
    /** Orderable only in this daily window (e.g. dinner only); both null = all day. */
    availableFrom: timeOfDay,
    availableUntil: timeOfDay,
    /** Heading on the printed comanda: categories with the same one print together. */
    ticketSection: optionalText(30),
    /** Off for drinks: a comanda added to a takeaway with only these does not print. */
    needsPreparation: z.boolean().default(true),
  })
  .refine((c) => (c.availableFrom === null) === (c.availableUntil === null), {
    message: "Indica sia l'orario di inizio sia quello di fine.",
    path: ["availableUntil"],
  });

export const reorderInput = z.object({
  ids: z.array(uuid).min(1).max(500),
});

export const variantInput = z.object({
  id: uuid.optional(),
  name: z
    .string()
    .trim()
    .min(1, { error: "Scrivi il nome del formato." })
    .max(60, { error: "Nome del formato: al massimo 60 caratteri." }),
  priceCents: cents,
  /** To take away, when it differs from the table's; null = the same. */
  takeawayPriceCents: cents.nullable().default(null),
  isAvailable: z.boolean().default(true),
  isDefault: z.boolean().default(false),
});

export const productInput = z.object({
  categoryId: uuid,
  name: z.string().trim().min(2).max(100),
  nameZh: optionalText(60),
  description: optionalText(600),
  descriptionZh: optionalText(300),
  // No limit on how many: the owner adds as many ingredients, formats and options as the menu has.
  ingredients: z.array(z.string().trim().min(1).max(60)).default([]),
  posCode: optionalText(12),
  priceCents: cents.min(0),
  /** To take away, when it costs less than at the table; null = the same. */
  takeawayPriceCents: cents.nullable().default(null),
  vatRateBps: z.number().int().min(0).max(2_500).default(1_000),
  isVisible: z.boolean().default(true),
  isFeatured: z.boolean().default(false),
  tags: z.array(productTag).max(7).default([]),
  spicyLevel: z.number().int().min(0).max(3).default(0),
  excludedFromDiscounts: z.boolean().default(false),
  allergens: z.array(allergen).max(14).default([]),
  mayContainAllergens: z.array(allergen).max(14).default([]),
  allergensDeclared: z.boolean().default(false),
  maxQuantityPerLine: z.number().int().min(1).max(99).default(30),
  modifierGroupIds: z.array(uuid).default([]),
  // An amaro or a gin comes in as many brands as the bar has.
  variants: z.array(variantInput).default([]),
});
export type ProductInput = z.infer<typeof productInput>;

export const availabilityInput = z.object({
  isAvailable: z.boolean(),
  /** "tomorrow" = back at the first service window of the next day. */
  until: z
    .union([z.literal("tomorrow"), isoDateTime])
    .nullable()
    .default(null),
});

export const availabilityBatchInput = availabilityInput.extend({
  productIds: z.array(uuid).min(1).max(200),
});

export const listQuery = z.object({
  q: z.string().trim().max(80).optional(),
  cursor: z.string().max(100).optional(),
  status: z.string().max(40).optional(),
});

export const modifierGroupInput = z
  .object({
    name: z.string().trim().min(2).max(60),
    description: optionalText(200),
    minSelect: z.number().int().min(0),
    maxSelect: z.number().int().min(1),
    maxTotalQuantity: z.number().int().min(1).max(1_000_000),
    isActive: z.boolean().default(true),
    options: z
      .array(
        z.object({
          id: uuid.optional(),
          name: z.string().trim().min(1).max(60),
          priceDeltaCents: z.number().int().min(-10_000).max(100_000),
          isAvailable: z.boolean().default(true),
          maxQuantity: z.number().int().min(1).max(10).default(1),
          allergens: z.array(allergen).max(14).default([]),
        }),
      )
      .min(1, { error: "Aggiungi almeno un'opzione." }),
  })
  .refine((g) => g.minSelect <= g.maxSelect, {
    error: "Il minimo non può superare il massimo.",
    path: ["minSelect"],
  })
  .refine((g) => g.maxSelect <= g.options.length, {
    error: "Il massimo supera il numero di opzioni.",
    path: ["maxSelect"],
  });

export const imageUploadMeta = z.object({
  productId: uuid,
  alt: z.string().trim().min(2).max(140),
});

/* ---------------------------------------------------------------- restaurant */

export const settingsInput = z.object({
  name: z.string().trim().min(2).max(60),
  tagline: optionalText(120),
  legalName: optionalText(120),
  vatNumber: optionalText(20),
  phone: phone.nullable().default(null),
  email: email.nullable().default(null),
  supportEmail: email.nullable().default(null),
  street: z.string().trim().min(2).max(120),
  streetNumber: z.string().trim().min(1).max(12),
  postalCode: z
    .string()
    .trim()
    .regex(/^\d{5}$/),
  city: z.string().trim().min(2).max(80),
  province: z.string().trim().min(2).max(40),
  formattedAddress: z.string().trim().min(5).max(240),
  location: latLng,
  googleReviewUrl: z.url().nullable().default(null),
  instagramUrl: z.url().nullable().default(null),
  facebookUrl: z.url().nullable().default(null),
  orderNumberPrefix: z
    .string()
    .trim()
    .regex(/^[A-Z]{1,4}$/, { error: "Da 1 a 4 lettere maiuscole." }),
  deliveryEnabled: z.boolean(),
  pickupEnabled: z.boolean(),
  autoAcceptOrders: z.boolean(),
  acceptanceEscalationMinutes: z.number().int().min(1).max(60),
  defaultPrepMinutes: z.number().int().min(1).max(120),
  prepTimeOptions: z.array(z.number().int().min(1).max(240)).min(1).max(10),
  schedulingEnabled: z.boolean(),
  slotIntervalMinutes: z.union([z.literal(10), z.literal(15), z.literal(20), z.literal(30)]),
  deliveryLeadMinutes: z.number().int().min(0).max(240),
  pickupLeadMinutes: z.number().int().min(0).max(240),
  maxScheduleDays: z.number().int().min(0).max(14),
  lastOrderBufferMinutes: z.number().int().min(0).max(120),
  maxRouteDistanceMeters: z.number().int().min(500).max(50_000).nullable(),
  maxTravelSeconds: z.number().int().min(300).max(7_200).nullable(),
  customerCancelWindowMinutes: z.number().int().min(0).max(240),
  onlinePaymentsEnabled: z.boolean(),
  cashOnDeliveryEnabled: z.boolean(),
  cashOnPickupEnabled: z.boolean(),
  tipsEnabled: z.boolean(),
  tipOptionsCents: z.array(cents.max(5_000)).max(5),
  serviceFeeCents: cents.max(1_000),
  /** Coperto per guest on table orders. */
  coverChargeCents: cents.max(1_000),
  phoneRequiredForDelivery: z.boolean(),
  phoneRequiredForPickup: z.boolean(),
  newOrderSoundEnabled: z.boolean(),
  newOrderSound: z.enum(["ringtone", "chime", "bell", "gong"]),
});
export type SettingsInput = z.infer<typeof settingsInput>;

export const pauseOrdersInput = z.object({
  paused: z.boolean(),
  minutes: z
    .number()
    .int()
    .min(5)
    .max(24 * 60)
    .nullable()
    .default(null),
  reason: optionalText(140),
});

export const openingHoursInput = z.object({
  kind: z.enum(["VENUE", "DELIVERY", "PICKUP"]),
  ranges: z
    .array(z.object({ weekday: z.number().int().min(1).max(7), opensAt: hhmm, closesAt: hhmm }))
    .max(7 * 6),
});

export const closureInput = z
  .object({
    startsAt: isoDateTime,
    endsAt: isoDateTime,
    reason: optionalText(140),
    appliesTo: z.array(orderFulfillmentType).max(3).default([]),
    isHoliday: z.boolean().default(false),
  })
  .refine((c) => new Date(c.endsAt) > new Date(c.startsAt), {
    error: "La fine deve essere dopo l'inizio.",
    path: ["endsAt"],
  });

/* ---------------------------------------------------------------- rooms and tables */

const roomName = z
  .string()
  .trim()
  .min(1, { error: "Dai un nome alla sala." })
  .max(40, { error: "Al massimo 40 caratteri." });
const tableLabel = z
  .string()
  .trim()
  .min(1, { error: "Scrivi il numero o il nome del tavolo." })
  .max(12, { error: "Al massimo 12 caratteri." });

/** A new room, with its tables numbered 1…n. */
export const diningRoomInput = z.object({
  name: roomName,
  tables: z.number().int().min(0).max(60, { error: "Al massimo 60 tavoli per sala." }).default(10),
});

export const diningRoomRenameInput = z.object({ name: roomName });

/** One more table in a room: without a label it takes the next number. */
export const diningTableAddInput = z.object({ label: tableLabel.optional() });

export const diningTableInput = z.object({
  label: tableLabel,
  seats: z.number().int().min(1).max(40, { error: "Al massimo 40 posti." }).nullable().default(null),
  isActive: z.boolean().default(true),
});

/**
 * A dish as the waiter takes it: size, how many, what to add or leave out, a note. Without a product
 * it is a line written by hand ("Scrivi qui": something not on the menu): its name, its price and
 * the menu section it goes with (printers and heading; null = the till only).
 */
export const staffOrderLine = z
  .object({
    productId: uuid.nullable().default(null),
    variantId: uuid.nullable().default(null),
    /**
     * Price of one, before the extras: the menu's when null. The waiter corrects a wrong price; a line
     * written by hand always has one.
     */
    priceCents: cents.max(100_000).nullable().default(null),
    name: z.string().trim().max(80, { error: "Al massimo 80 caratteri." }).nullable().default(null),
    categoryId: uuid.nullable().default(null),
    quantity: z.number().int().min(1).max(99, { error: "Al massimo 99 per riga." }),
    /** Added ingredients ("doppia mozzarella"), priced by whoever takes the order. */
    extras: z
      .array(
        z.object({
          name: z.string().trim().min(1, { error: "Scrivi cosa aggiungere." }).max(60),
          priceCents: cents.max(10_000),
          quantity: z.number().int().min(1).max(5).default(1),
        }),
      )
      .max(15)
      .default([]),
    /** Ingredients left out ("senza cipolla"). */
    removed: z.array(z.string().trim().min(1).max(60)).max(15).default([]),
    notes: optionalText(200),
    /** "È come antipasto?": a pizza to come out with the antipasti. */
    asStarter: z.boolean().default(false),
    /** Pizza half and half: the other half (the first is `productId`). */
    half: uuid.nullable().default(null),
    /** Pizza "familiare". */
    family: z.boolean().default(false),
  })
  .superRefine((line, ctx) => {
    if (line.productId) return;
    if (!line.name) ctx.addIssue({ code: "custom", path: ["name"], message: "Scrivi cosa hanno ordinato." });
    if (line.priceCents === null)
      ctx.addIssue({ code: "custom", path: ["priceCents"], message: "Scrivi il prezzo." });
    if (line.variantId)
      ctx.addIssue({
        code: "custom",
        path: ["variantId"],
        message: "Una riga scritta a mano non ha formati.",
      });
  });

/**
 * A comanda taken from the phone: at a table or for takeaway. At a table already open it is added
 * to its tab; `tabId` adds it to an open takeaway (or any open tab).
 */
export const staffOrderInput = z
  .object({
    /** One per comanda on the phone: a double tap or a retry never sends it twice. */
    idempotencyKey: z.string().min(8).max(100),
    mode: z.enum(["TABLE", "TAKEAWAY"]),
    tableId: uuid.nullable().default(null),
    /** Added to this open tab (an addition to a takeaway); the mode and table are the tab's. */
    tabId: uuid.nullable().default(null),
    /** Guests at the table; null = unchanged (an addition to a table already open). */
    covers: z.number().int().min(0).max(99, { error: "Al massimo 99 coperti." }).nullable().default(null),
    customerName: optionalText(80),
    customerPhone: phone.nullable().default(null),
    /** Takeaway: when the customer comes back for it (null = as soon as it is ready). */
    pickupAt: isoDateTime.nullable().default(null),
    notes: optionalText(500),
    lines: z.array(staffOrderLine).min(1, { error: "La comanda è vuota." }).max(100),
    /**
     * "Cambia" from Conti aperti: this comanda takes the place of these lines of the bill
     * (Margherita → Diavola). The stations that made them are told not to.
     */
    replaces: z
      .array(z.object({ itemId: uuid, quantity: z.number().int().min(1).max(999) }))
      .max(200)
      .default([]),
  })
  .superRefine((v, ctx) => {
    if (v.replaces.length && !v.tabId)
      ctx.addIssue({
        code: "custom",
        path: ["tabId"],
        message: "Cambio senza conto: riaprilo da Conti aperti.",
      });
    if (new Set(v.replaces.map((r) => r.itemId)).size !== v.replaces.length)
      ctx.addIssue({ code: "custom", path: ["replaces"], message: "Ogni riga una volta sola." });
    // Takeaway: the name is optional (we choose whether to ask it).
    if (v.mode === "TABLE" && !v.tableId && !v.tabId)
      ctx.addIssue({ code: "custom", path: ["tableId"], message: "Scegli il tavolo." });
  });
export type StaffOrderInput = z.infer<typeof staffOrderInput>;

/**
 * "Aggiungi al menu" while taking a comanda: something asked for that the menu did not have yet.
 * Name, price and section; the rest (photo, description, allergens) from Menu later.
 */
export const staffMenuProductInput = z.object({
  name: z.string().trim().min(2, { error: "Scrivi il nome." }).max(80, { error: "Al massimo 80 caratteri." }),
  priceCents: cents.max(100_000, { error: "Prezzo troppo alto." }),
  categoryId: uuid,
});

/** Customers who move: a takeaway that sits down, a table that takes it away, a change of table. */
export const tabMoveInput = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("TABLE"),
    tableId: uuid,
    covers: z.number().int().min(0).max(99, { error: "Al massimo 99 coperti." }).optional(),
  }),
  z.object({
    mode: z.literal("TAKEAWAY"),
    customerName: optionalText(80),
  }),
]);

export const tabCoversInput = z.object({
  covers: z.number().int().min(0).max(99, { error: "Al massimo 99 coperti." }),
});

export const tabUpdateInput = z.object({
  customerName: optionalText(80),
});

/** Paid: cash, card (POS) or both (the cash part given, the rest on the card). */
export const tabCloseInput = z.discriminatedUnion("method", [
  z.object({ method: z.literal("CASH") }),
  z.object({ method: z.literal("CARD") }),
  z.object({
    method: z.literal("SPLIT"),
    cashCents: z.number().int().min(1, { error: "Scrivi quanto in contanti." }).max(10_000_000),
  }),
]);
export type TabCloseInput = z.infer<typeof tabCloseInput>;

/** Lines of an open bill and how many of each (to pay now, or to take off). */
const someLines = z
  .array(
    z.object({
      itemId: uuid,
      quantity: z.number().int().min(1).max(999),
    }),
  )
  .max(200)
  .refine((lines) => new Set(lines.map((l) => l.itemId)).size === lines.length, {
    error: "Ogni riga una volta sola.",
  });
const tabLines = someLines.refine((lines) => lines.length > 0, { error: "Scegli almeno una cosa." });

/**
 * Someone pays their part before the bill is closed: these lines, and the coperti of how many people
 * they pay for ("pago io per 2"), in cash or by card.
 */
export const tabPayInput = z
  .object({
    lines: someLines,
    covers: z.number().int().min(0).max(99).default(0),
    method: z.enum(["CASH", "CARD"]),
  })
  .refine((p) => p.lines.length > 0 || p.covers > 0, {
    error: "Scegli almeno una cosa.",
    path: ["lines"],
  });
export type TabPayInput = z.infer<typeof tabPayInput>;

/** Lines taken off the bill (a mistake, a change of mind): the stations that printed them are told. */
export const tabRemoveInput = z.object({ lines: tabLines });
export type TabRemoveInput = z.infer<typeof tabRemoveInput>;

/** "Ristampa" from Conti aperti: some comande of the tab, where they normally go or on one printer. */
export const tabPrintInput = z.object({
  orderIds: z.array(uuid).min(1, { error: "Scegli almeno una comanda." }),
  /** Always the one printer chosen: a reprint comes out once, there. */
  printerId: uuid,
  /** Several comande as one ticket ("unisci"): the same dish of two comande reads "2x". */
  merge: z.boolean().default(false),
});
export type TabPrintInput = z.infer<typeof tabPrintInput>;

/** "Chiusura di giornata". `force`: close even with tables still open (they go to the next day). */
export const dayCloseInput = z.object({
  force: z.boolean().default(false),
  /** The report at the bancone: only when asked (it can be printed later from the list). */
  print: z.boolean().default(false),
});
export type StaffOrderLineInput = z.input<typeof staffOrderLine>;

export const deliveryZoneInput = z
  .object({
    name: z.string().trim().min(2).max(60),
    type: z.enum(["POLYGON", "CIRCLE", "DISTANCE_BAND"]),
    isActive: z.boolean(),
    priority: z.number().int().min(1).max(100),
    deliveryFeeCents: cents.max(5_000),
    minimumOrderCents: cents.max(20_000),
    freeDeliveryThresholdCents: cents.max(50_000).nullable(),
    etaAdjustmentMinutes: z.number().int().min(-15).max(60),
    polygon: z.array(latLng).min(3).max(400).nullable(),
    center: latLng.nullable(),
    radiusMeters: z.number().int().min(50).max(30_000).nullable(),
    minDistanceMeters: z.number().int().min(0).max(50_000).nullable(),
    maxDistanceMeters: z.number().int().min(100).max(50_000).nullable(),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .nullable()
      .default(null),
  })
  .refine((z) => z.type !== "POLYGON" || (z.polygon?.length ?? 0) >= 3, {
    error: "Disegna almeno 3 punti.",
    path: ["polygon"],
  })
  .refine((z) => z.type !== "CIRCLE" || (z.center && z.radiusMeters), {
    error: "Indica centro e raggio.",
    path: ["radiusMeters"],
  })
  .refine((z) => z.type !== "DISTANCE_BAND" || z.maxDistanceMeters !== null, {
    error: "Indica la distanza massima della fascia.",
    path: ["maxDistanceMeters"],
  });

/* ---------------------------------------------------------------- people */

export const riderInput = z.object({
  name: personName,
  email,
  phone: phone.nullable().default(null),
  vehicle: optionalText(40),
  password: z.string().min(10, { error: "Almeno 10 caratteri." }).max(128).optional(),
});

/** New team member: gets a temporary password, shown once to the admin, to change at first sign-in. */
export const staffInput = z.object({
  name: personName,
  email,
  role: z.enum(["STAFF", "ADMIN", "SUPER_ADMIN"]),
});

/** Changing one's own password (the temporary one first). */
export const passwordChangeInput = z
  .object({
    currentPassword: z.string().min(1, { error: "Inserisci la password attuale." }).max(128),
    newPassword: z
      .string()
      .min(10, { error: "Almeno 10 caratteri." })
      .max(128, { error: "Massimo 128 caratteri." }),
  })
  .refine((v) => v.newPassword !== v.currentPassword, {
    error: "Scegli una password diversa da quella attuale.",
    path: ["newPassword"],
  });

export const staffUpdateInput = z
  .object({
    role: z.enum(["STAFF", "ADMIN", "SUPER_ADMIN"]).optional(),
    disabled: z.boolean().optional(),
  })
  .refine((v) => v.role !== undefined || v.disabled !== undefined, { error: "Nessuna modifica." });

export const riderUpdateInput = z.object({
  displayName: z.string().trim().min(2).max(40).optional(),
  phone: phone.nullable().optional(),
  vehicle: optionalText(40).optional(),
  isActive: z.boolean().optional(),
});

export const supportReplyInput = z.object({
  body: z.string().trim().min(2).max(4000),
  status: z.enum(["OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED"]).optional(),
});

export const supportStatusInput = z.object({
  status: z.enum(["OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED"]),
});

export const assignRiderInput = z.object({ riderId: uuid });

/* ---------------------------------------------------------------- promotions & loyalty */

export const couponInput = z
  .object({
    code: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9-]{3,30}$/, { error: "Da 3 a 30 caratteri: lettere, numeri e trattini." })
      .nullable(),
    name: z.string().trim().min(2).max(80),
    description: optionalText(300),
    type: z.enum(["PERCENTAGE", "FIXED_AMOUNT", "FREE_DELIVERY"]),
    percentBps: z.number().int().min(100).max(10_000).nullable(),
    amountCents: cents.max(100_000).nullable(),
    maxDiscountCents: cents.nullable(),
    minSubtotalCents: cents.nullable(),
    startsAt: isoDateTime.nullable(),
    endsAt: isoDateTime.nullable(),
    isActive: z.boolean(),
    autoApply: z.boolean(),
    isPublic: z.boolean(),
    maxRedemptions: z.number().int().min(1).max(1_000_000).nullable(),
    perCustomerLimit: z.number().int().min(1).max(1_000).nullable(),
    fulfillmentTypes: z.array(fulfillmentType).max(2),
    newCustomersOnly: z.boolean(),
    includedProductIds: z.array(uuid).max(500),
    includedCategoryIds: z.array(uuid).max(100),
  })
  .refine((c) => c.type !== "PERCENTAGE" || c.percentBps !== null, {
    error: "Indica la percentuale.",
    path: ["percentBps"],
  })
  .refine((c) => c.type !== "FIXED_AMOUNT" || c.amountCents !== null, {
    error: "Indica l'importo.",
    path: ["amountCents"],
  })
  .refine((c) => c.autoApply || c.code !== null, {
    error: "Serve un codice, oppure attiva l'applicazione automatica.",
    path: ["code"],
  })
  .refine((c) => !c.startsAt || !c.endsAt || new Date(c.endsAt) > new Date(c.startsAt), {
    error: "La fine deve essere dopo l'inizio.",
    path: ["endsAt"],
  });
export type CouponInput = z.infer<typeof couponInput>;

export const loyaltyConfigInput = z.object({
  enabled: z.boolean(),
  programName: z.string().trim().min(2).max(40),
  pointsPerEuro: z.number().int().min(1).max(100),
  expiryMonths: z.number().int().min(1).max(60).nullable(),
  birthdayBonusPoints: z.number().int().min(0).max(10_000),
  signupBonusPoints: z.number().int().min(0).max(10_000),
  tiers: z
    .array(
      z.object({
        key: z
          .string()
          .trim()
          .regex(/^[a-z0-9-]{2,20}$/),
        name: z.string().trim().min(2).max(30),
        minLifetimePoints: z.number().int().min(0).max(1_000_000),
        multiplierBps: z.number().int().min(10_000).max(50_000),
      }),
    )
    .max(6),
});

export const loyaltyRewardInput = z.object({
  name: z.string().trim().min(2).max(80),
  description: optionalText(300),
  pointsCost: z.number().int().min(1).max(1_000_000),
  couponType: z.enum(["PERCENTAGE", "FIXED_AMOUNT", "FREE_DELIVERY"]),
  percentBps: z.number().int().min(100).max(10_000).nullable(),
  amountCents: cents.max(100_000).nullable(),
  validDays: z.number().int().min(1).max(365),
  isActive: z.boolean(),
});

export const analyticsQuery = z.object({
  range: z.enum(["today", "7d", "30d", "custom"]).default("7d"),
  from: isoDateTime.optional(),
  to: isoDateTime.optional(),
});

export const loyaltyAdjustInput = z.object({
  userId: uuid,
  points: z
    .number()
    .int()
    .min(-100_000)
    .max(100_000)
    .refine((n) => n !== 0),
  description: z.string().trim().min(3).max(140),
});

/* ------------------------------------------------------------------ printing */

const hostname = z
  .string()
  .trim()
  .min(1, "Indica l'indirizzo della stampante.")
  .max(253)
  .regex(
    /^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$|^\[?[0-9a-fA-F:]+\]?$/,
    "Indirizzo IP o nome non valido.",
  );

export const printAgentInput = z.object({
  name: z.string().trim().min(2, "Dai un nome al computer.").max(60),
});

export const printerInput = z
  .object({
    name: z.string().trim().min(2, "Dai un nome alla stampante.").max(40),
    role: z.enum(["KITCHEN", "CASHIER", "BAR", "OTHER"]),
    model: z.string().trim().min(2).max(60),
    agentId: uuid.nullable(),
    transport: z.enum(["tcp", "windows-share", "device", "fpmate"]),
    host: hostname.nullable().default(null),
    port: z.coerce.number().int().min(1).max(65535).default(9100),
    /** Windows shared printer name, or Linux device path. */
    target: z
      .string()
      .trim()
      .max(120)
      .regex(/^[^"<>|*?\r\n]+$/, "Nome non valido.")
      .nullable()
      .default(null),
    paperWidthMm: z.union([z.literal(58), z.literal(80)]).default(80),
    columns: z.coerce.number().int().min(24).max(64).nullable().default(null),
    codePage: z.enum(["cp858", "cp850", "wpc1252", "ascii"]).nullable().default(null),
    copies: z.coerce.number().int().min(1).max(3).default(1),
    showPrices: z.boolean().default(false),
    autoPrint: z.boolean().default(true),
    // Off by default: a cancelled order prints nothing (no wasted paper).
    printCancellations: z.boolean().default(false),
    categoryIds: z.array(uuid).max(100).default([]),
    /**
     * Also these, only together with a dish of `sideWithCategoryIds` (antipasti with pizzas). Left
     * out = unchanged (the printer window does not edit them yet).
     */
    sideCategoryIds: z.array(uuid).max(100).optional(),
    sideWithCategoryIds: z.array(uuid).max(100).optional(),
    fulfillmentTypes: z.array(orderFulfillmentType).max(3).default([]),
    statusCheck: z.boolean().default(true),
    isEnabled: z.boolean().default(true),
  })
  .refine((p) => (p.transport !== "tcp" && p.transport !== "fpmate") || !!p.host, {
    message: "Indica l'indirizzo IP della stampante.",
    path: ["host"],
  })
  .refine((p) => p.transport === "tcp" || p.transport === "fpmate" || !!p.target, {
    message: "Indica il nome della stampante condivisa o della porta.",
    path: ["target"],
  });

export const printJobAction = z.object({ action: z.enum(["retry", "cancel"]) });

export const orderPrintInput = z.object({
  /** One printer, or every printer of the order when missing. */
  printerId: uuid.nullable().default(null),
});
