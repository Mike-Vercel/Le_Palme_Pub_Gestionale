import { BUSINESS_DETAILS } from "@lepalme/types";
/**
 * Reference data and restaurant configuration. Identity, address and contacts are Le Palme Pub's;
 * opening hours still come from the starting catalog snapshot until the pub's own replace them.
 * Idempotent: existing rows edited from the admin are never overwritten.
 */
import type { Database } from "../client";
import type { NormalizedCatalog } from "../catalog-source/types";

const ALLERGENS = [
  ["GLUTEN", "Glutine", "Cereali contenenti glutine: grano, segale, orzo, avena, farro, kamut e derivati."],
  ["CRUSTACEANS", "Crostacei", "Crostacei e prodotti a base di crostacei."],
  ["EGGS", "Uova", "Uova e prodotti a base di uova."],
  ["FISH", "Pesce", "Pesce e prodotti a base di pesce."],
  ["PEANUTS", "Arachidi", "Arachidi e prodotti a base di arachidi."],
  ["SOYBEANS", "Soia", "Soia e prodotti a base di soia."],
  ["MILK", "Latte", "Latte e prodotti a base di latte, incluso il lattosio."],
  [
    "NUTS",
    "Frutta a guscio",
    "Mandorle, nocciole, noci, anacardi, noci pecan, noci del Brasile, pistacchi, noci macadamia.",
  ],
  ["CELERY", "Sedano", "Sedano e prodotti a base di sedano."],
  ["MUSTARD", "Senape", "Senape e prodotti a base di senape."],
  ["SESAME", "Sesamo", "Semi di sesamo e prodotti a base di semi di sesamo."],
  ["SULPHITES", "Solfiti", "Anidride solforosa e solfiti in concentrazioni superiori a 10 mg/kg o 10 mg/l."],
  ["LUPIN", "Lupini", "Lupini e prodotti a base di lupini."],
  ["MOLLUSCS", "Molluschi", "Molluschi e prodotti a base di molluschi."],
] as const;

export async function seedReference(db: Database, catalog: NormalizedCatalog): Promise<void> {
  for (const [code, name, description] of ALLERGENS) {
    await db.allergenInfo.upsert({
      where: { code },
      create: { code, name, description },
      update: { name, description },
    });
  }

  const r = catalog.restaurant;
  const existing = await db.restaurantSettings.findUnique({ where: { id: "default" } });
  if (!existing) {
    await db.restaurantSettings.create({
      data: {
        id: "default",
        name: "Le Palme Pub",
        legalName: BUSINESS_DETAILS.legalName || null,
        vatNumber: BUSINESS_DETAILS.vatNumber || null,
        onlinePaymentsEnabled: false,
        tagline: "Pub · Pizzeria",
        orderNumberPrefix: "LP",
        // Le Palme Pub's public details (menu site and Google Maps listing).
        phone: "+393899332024",
        street: "Via Giuseppe Garibaldi",
        streetNumber: "282",
        postalCode: "90020",
        city: "Ventimiglia di Sicilia",
        province: "PA",
        country: "IT",
        formattedAddress: "Via Giuseppe Garibaldi 282, 90020 Ventimiglia di Sicilia PA",
        lat: 37.9222637,
        lng: 13.5744134,
        instagramUrl: "https://www.instagram.com/le_palme_pub/",
        googlePlaceId: null,
        googleReviewUrl: null,
        priceRange: "€10–20 a persona",
        timezone: r.timezone,
        deliveryLeadMinutes: r.deliveryLeadMinutes,
        pickupLeadMinutes: r.pickupLeadMinutes,
        maxScheduleDays: r.maxScheduleDays,
        customerCancelWindowMinutes: r.customerCancelWindowMinutes,
        defaultPrepMinutes: r.pickupLeadMinutes,
        deliveryFeeVatRateBps: r.deliveryFeeVatRateBps,
        cashOnDeliveryEnabled: true,
        cashOnPickupEnabled: true,
        loyalty: {
          enabled: false,
          programName: "Le Palme Club",
          pointsPerEuro: 1,
          tiers: [],
          expiryMonths: 12,
          birthdayBonusPoints: 0,
          signupBonusPoints: 0,
        },
      },
    });
  }

  // Fill missing public legal fields without overwriting admin edits.
  const hasLegal = Boolean(BUSINESS_DETAILS.legalName || BUSINESS_DETAILS.vatNumber);
  if (hasLegal && existing && (!existing.legalName || !existing.vatNumber)) {
    await db.restaurantSettings.update({
      where: { id: "default" },
      data: {
        legalName: existing.legalName || BUSINESS_DETAILS.legalName || null,
        vatNumber: existing.vatNumber || BUSINESS_DETAILS.vatNumber || null,
      },
    });
  }

  if ((await db.openingHour.count()) === 0) {
    const rows = [
      ...r.venueHours.map((h, i) => ({ kind: "VENUE" as const, ...h, position: i })),
      ...r.deliveryHours.map((h, i) => ({ kind: "DELIVERY" as const, ...h, position: i })),
      ...r.pickupHours.map((h, i) => ({ kind: "PICKUP" as const, ...h, position: i })),
    ];
    await db.openingHour.createMany({ data: rows });
  }
  // No delivery zones or automatic promotions: Le Palme Pub takes orders at the table and for takeaway.
}
