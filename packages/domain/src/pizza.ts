/**
 * Prices that depend on how the dish is served and made: at the table or to take away, a pizza
 * half and half, a familiare. Shared by the phone (what the waiter sees) and the server (what is
 * charged).
 */

/**
 * Sections that make a meal: pizzas, panini, hamburger. Only a table with at least one of them pays
 * the drinks "servito"; drinks and antipasti alone pay the lower price, as to take away.
 */
export function isMealSection(category: { name: string; ticketSection: string | null }): boolean {
  return /pizz|panin|hamburg/i.test(`${category.ticketSection ?? ""} ${category.name}`);
}

/** A familiare costs its two halves (twice the pizza when it is one flavour) plus this. */
export const FAMILY_SURCHARGE_CENTS = 200;

/**
 * Price of a dish, or of one of its formats: "servito" (at a table with a pizza or a panino) or not
 * (takeaway, or drinks and antipasti only). A null lower price = the same.
 */
export function servedPriceCents(
  item: { priceCents: number; takeawayPriceCents: number | null },
  served: boolean,
): number {
  return served ? item.priceCents : (item.takeawayPriceCents ?? item.priceCents);
}

/** Price of a dish in its usual format (the default one when it has formats), where it is eaten. */
export function defaultServedCents(
  p: {
    priceCents: number;
    takeawayPriceCents: number | null;
    variants: { priceCents: number; takeawayPriceCents: number | null; isDefault: boolean }[];
  },
  atTable: boolean,
): number {
  const variant = p.variants.find((v) => v.isDefault) ?? p.variants[0];
  return servedPriceCents(variant ?? p, atTable);
}

/**
 * One pizza before its extras. Half and half costs the dearer half; a familiare costs both halves
 * (the same pizza twice when whole) plus the surcharge: Margherita 5 + Capricciosa 7 + 2 = 14.
 */
export function pizzaPriceCents(mainCents: number, halfCents: number | null, family: boolean): number {
  if (family) return mainCents + (halfCents ?? mainCents) + FAMILY_SURCHARGE_CENTS;
  return halfCents === null ? mainCents : Math.max(mainCents, halfCents);
}

/** How the line is called on the comanda: "Margherita / Capricciosa". */
export function pizzaName(mainName: string, halfName: string | null): string {
  return halfName ? `${mainName} / ${halfName}` : mainName;
}

const HALF_MARK = " · metà ";

/** An addition on one half of a familiare says which half: "Patatine · metà Margherita". */
export function onHalfName(extra: string, pizza: string): string {
  return `${extra.trim()}${HALF_MARK}${pizza.trim()}`.slice(0, 60);
}

/** The addition itself, without its half: "Patatine · metà Margherita" → "Patatine". */
export function offHalfName(name: string): string {
  const at = name.indexOf(HALF_MARK);
  return (at < 0 ? name : name.slice(0, at)).trim();
}

/** The format line under the name: "Familiare · metà e metà". */
export function pizzaVariant(variantName: string | null, half: boolean, family: boolean): string | null {
  const parts = [variantName, family ? "Familiare" : null, half ? "metà e metà" : null].filter(Boolean);
  return parts.length ? parts.join(" · ") : null;
}
