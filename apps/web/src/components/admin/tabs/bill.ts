import type { TabOrderDTO } from "@lepalme/types";

type Item = TabOrderDTO["items"][number];

/** A line of the whole bill: the same dish from several comande, added up. */
export interface BillItem extends Item {
  /** The order lines it stands for. */
  ids: string[];
}

/** Same dish, same changes, same price: one line on the bill. */
const sameLine = (i: Item) =>
  JSON.stringify([
    i.name,
    i.variant,
    i.notes ?? "",
    i.asStarter,
    i.unitPriceCents,
    i.modifiers.map((m) => `${m.removed ? "-" : "+"}${m.quantity}×${m.name}`).sort(),
  ]);

/**
 * All the comande of a bill as one, as the customers see it: a margherita in the first comanda
 * and one in an addition read "2× Margherita". Cancelled comande are left out.
 */
export function billItems(orders: readonly TabOrderDTO[]): BillItem[] {
  const lines = new Map<string, BillItem>();
  for (const o of orders) {
    if (o.cancelled) continue;
    for (const i of o.items) {
      const key = sameLine(i);
      const known = lines.get(key);
      if (known) {
        known.quantity += i.quantity;
        known.lineTotalCents += i.lineTotalCents;
        known.paidQuantity += i.paidQuantity;
        known.ids.push(i.id);
      } else lines.set(key, { ...i, ids: [i.id] });
    }
  }
  return [...lines.values()];
}

export interface BillSection {
  name: string;
  items: BillItem[];
  /** How many portions. */
  quantity: number;
  totalCents: number;
}

/**
 * The bill under the comanda's headings (ANTIPASTI, PIZZE, BIBITE…), in menu order: sections with
 * the same heading are one. Lines with no section go last, under "ALTRO".
 */
export function billSections(items: readonly BillItem[]): BillSection[] {
  const sections = new Map<string, BillSection & { position: number }>();
  for (const i of items) {
    const name = i.section?.name.trim() || "Altro";
    const position = i.section?.position ?? Number.MAX_SAFE_INTEGER;
    const key = name.toLowerCase();
    let s = sections.get(key);
    if (!s) sections.set(key, (s = { name, position, items: [], quantity: 0, totalCents: 0 }));
    s.position = Math.min(s.position, position);
    s.items.push(i);
    s.quantity += i.quantity;
    s.totalCents += i.lineTotalCents;
  }
  return [...sections.values()]
    .sort((a, b) => a.position - b.position)
    .map((s) => ({ name: s.name, items: s.items, quantity: s.quantity, totalCents: s.totalCents }));
}
