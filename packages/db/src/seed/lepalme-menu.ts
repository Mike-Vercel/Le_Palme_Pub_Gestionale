/**
 * Le Palme Pub's menu (data/lepalme/menu.json, transcribed from the pub's menu site).
 *
 * Idempotent: sections and dishes are matched on (sourceProvider "lepalme", sourceId) and created
 * once, never overwritten, so names and prices changed from the back office stay. The starting
 * catalog of the platform this project comes from is retired: its dishes are deleted (soft), its
 * sections hidden, its option groups, promotions and delivery zones switched off.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Database } from "../client";
import type { Allergen, ProductTag } from "../generated/prisma/client";

const PROVIDER = "lepalme";
const STARTING_CATALOG = "brenvo";
const here = path.dirname(fileURLToPath(import.meta.url));

export interface LePalmeMenu {
  source: string;
  capturedAt: string;
  coverChargeCents: number;
  vatRateBps: number;
  /**
   * Choices with a price that compose a dish made to order (the schiacciata's fillings): the back
   * office's "Opzioni". Created once, then managed from there.
   */
  optionGroups?: {
    id: string;
    name: string;
    /** 1: the dish is composed with them (its editor opens at once). */
    minSelect?: number;
    maxSelect: number;
    /**
     * Menu sections whose dishes get the group when it is created (the bar additions on every
     * drink). Later the back office decides, dish by dish.
     */
    categories?: string[];
    /** Dishes ("<section>/<dish>") that get the group when it is created (the cuddiruni's base). */
    products?: string[];
    options: { name: string; priceCents: number }[];
  }[];
  categories: {
    id: string;
    name: string;
    /** Heading on the printed comanda: "ANTIPASTI", "PIZZE"... */
    ticketSection: string;
    /** false for drinks: a takeaway addition of drinks only does not print. */
    needsPreparation?: boolean;
    products: {
      id: string;
      name: string;
      description: string | null;
      priceCents: number;
      /** To take away, when it costs less than at the table (most drinks: 180 instead of 200). */
      takeawayPriceCents?: number;
      variants: { name: string; priceCents: number }[];
      allergens: Allergen[];
      allergensDeclared: boolean;
      tags: ProductTag[];
      spicyLevel: number;
      /** Ids of `optionGroups` offered with the dish. */
      optionGroups?: string[];
    }[];
  }[];
}

export function loadLePalmeMenu(): LePalmeMenu {
  return JSON.parse(
    fs.readFileSync(path.resolve(here, "../../data/lepalme/menu.json"), "utf8"),
  ) as LePalmeMenu;
}

/** "Pomodoro, mozzarella fior di latte, funghi." → ["Pomodoro", "Mozzarella fior di latte", "Funghi"]. */
export function ingredientsOf(description: string | null): string[] {
  if (!description) return [];
  const recipe = description.split(" · ").at(-1)!;
  return recipe
    .replace(/\([^)]*\)/g, "")
    .replace(/^(focaccia|schiacciata) con /i, "")
    .replace(/\.$/, "")
    .split(/,\s*/)
    .map((s) => s.trim())
    .filter((s) => s.length > 1 && s.length <= 40)
    .map((s) => s[0]!.toUpperCase() + s.slice(1));
}

async function freeSlug(taken: (slug: string) => Promise<boolean>, base: string): Promise<string> {
  let slug = base;
  for (let n = 2; await taken(slug); n++) slug = `${base}-${n}`;
  return slug;
}

export async function seedLePalmeMenu(db: Database) {
  const menu = loadLePalmeMenu();
  const report = { categories: 0, products: 0, retired: 0, sections: 0, optionGroups: 0 };

  // The starting catalog leaves the menu (orders keep their own copy of names and prices).
  const now = new Date();
  report.retired = (
    await db.product.updateMany({
      where: { sourceProvider: STARTING_CATALOG, deletedAt: null },
      data: { deletedAt: now, isVisible: false },
    })
  ).count;
  await db.category.updateMany({
    where: { sourceProvider: STARTING_CATALOG, isVisible: true },
    data: { isVisible: false },
  });
  await db.modifierGroup.updateMany({
    where: { sourceProvider: STARTING_CATALOG, isActive: true },
    data: { isActive: false },
  });
  await db.coupon.updateMany({
    where: { sourceProvider: STARTING_CATALOG, isActive: true },
    data: { isActive: false },
  });
  await db.deliveryZone.updateMany({
    where: { sourceProvider: STARTING_CATALOG, isActive: true },
    data: { isActive: false },
  });

  // Option groups first: new dishes are linked to them.
  const groupIds = new Map<string, string>();
  const created: NonNullable<LePalmeMenu["optionGroups"]> = [];
  for (const g of menu.optionGroups ?? []) {
    const where = { sourceProvider_sourceId: { sourceProvider: PROVIDER, sourceId: g.id } };
    let group = await db.modifierGroup.findUnique({ where, select: { id: true } });
    if (!group) {
      group = await db.modifierGroup.create({
        data: {
          name: g.name,
          minSelect: g.minSelect ?? 0,
          maxSelect: g.maxSelect,
          maxTotalQuantity: g.maxSelect,
          sourceProvider: PROVIDER,
          sourceId: g.id,
          modifiers: {
            create: g.options.map((o, position) => ({
              name: o.name,
              priceDeltaCents: o.priceCents,
              position,
              sourceProvider: PROVIDER,
              sourceId: `${g.id}/${position}`,
            })),
          },
        },
        select: { id: true },
      });
      report.optionGroups++;
      created.push(g);
    }
    groupIds.set(g.id, group.id);
  }

  for (const [position, c] of menu.categories.entries()) {
    let category = await db.category.findUnique({
      where: { sourceProvider_sourceId: { sourceProvider: PROVIDER, sourceId: c.id } },
    });
    if (!category) {
      const slug = await freeSlug(
        async (s) => !!(await db.category.findUnique({ where: { slug: s } })),
        c.id,
      );
      category = await db.category.create({
        data: {
          slug,
          name: c.name,
          position,
          ticketSection: c.ticketSection,
          needsPreparation: c.needsPreparation ?? true,
          sourceProvider: PROVIDER,
          sourceId: c.id,
        },
      });
      report.categories++;
    } else if (category.ticketSection === null) {
      // Sections created before the comanda headings existed get theirs (a heading set from the
      // back office is kept).
      await db.category.update({ where: { id: category.id }, data: { ticketSection: c.ticketSection } });
      report.sections++;
    }

    for (const [index, p] of c.products.entries()) {
      const sourceId = `${c.id}/${p.id}`;
      const existing = await db.product.findUnique({
        where: { sourceProvider_sourceId: { sourceProvider: PROVIDER, sourceId } },
        select: { id: true },
      });
      if (existing) continue;
      const slug = await freeSlug(async (s) => !!(await db.product.findUnique({ where: { slug: s } })), p.id);
      await db.product.create({
        data: {
          slug,
          categoryId: category.id,
          name: p.name,
          description: p.description,
          ingredients: ingredientsOf(p.description),
          priceCents: p.priceCents,
          takeawayPriceCents: p.takeawayPriceCents ?? null,
          vatRateBps: menu.vatRateBps,
          tags: p.tags,
          spicyLevel: p.spicyLevel,
          allergensDeclared: p.allergensDeclared,
          position: index,
          sourceProvider: PROVIDER,
          sourceId,
          sourceData: { menu: menu.source, capturedAt: menu.capturedAt },
          variants: {
            create: p.variants.map((v, i) => ({
              name: v.name,
              priceCents: v.priceCents,
              isDefault: i === 0,
              position: i,
            })),
          },
          allergens: { create: p.allergens.map((allergen) => ({ allergen })) },
          modifierGroups: {
            create: (p.optionGroups ?? []).flatMap((id, i) => {
              const groupId = groupIds.get(id);
              return groupId ? [{ groupId, position: i }] : [];
            }),
          },
        },
      });
      report.products++;
    }
  }

  // A group just created goes on the dishes of its sections already in the menu (once: afterwards
  // the back office adds or removes it dish by dish).
  for (const g of created) {
    if (!g.categories?.length && !g.products?.length) continue;
    const products = await db.product.findMany({
      where: {
        deletedAt: null,
        OR: [
          { category: { sourceProvider: PROVIDER, sourceId: { in: g.categories ?? [] } } },
          { sourceProvider: PROVIDER, sourceId: { in: g.products ?? [] } },
        ],
      },
      select: { id: true, _count: { select: { modifierGroups: true } } },
    });
    await db.productModifierGroup.createMany({
      data: products.map((p) => ({
        productId: p.id,
        groupId: groupIds.get(g.id)!,
        position: p._count.modifierGroups,
      })),
      skipDuplicates: true,
    });
  }
  return report;
}
