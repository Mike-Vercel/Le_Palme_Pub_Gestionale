import type { TabOrderDTO } from "@lepalme/types";
import { describe, expect, it } from "vitest";
import { billItems, billSections } from "./bill";

type Item = TabOrderDTO["items"][number];

const PIZZE = { name: "PIZZE", position: 3 };
const BIBITE = { name: "Bibite", position: 7 };

let n = 0;
const item = (name: string, quantity: number, unit: number, more: Partial<Item> = {}): Item => ({
  id: `i${++n}`,
  quantity,
  name,
  variant: null,
  modifiers: [],
  notes: null,
  unitPriceCents: unit,
  lineTotalCents: unit * quantity,
  paidQuantity: 0,
  asStarter: false,
  section: PIZZE,
  ...more,
});

const order = (sequence: number, items: Item[], cancelled = false): TabOrderDTO => ({
  id: `o${sequence}`,
  number: `LP${sequence}`,
  sequence,
  placedAt: "2026-12-05T19:00:00.000Z",
  takenByName: null,
  status: "CONFIRMED" as TabOrderDTO["status"],
  cancelled,
  notes: null,
  replaced: null,
  subtotalCents: 0,
  serviceFeeCents: 0,
  totalCents: 0,
  items,
});

describe("conto aperto: tutto in una card", () => {
  it("unisce lo stesso piatto di più comande, tiene a parte quello modificato", () => {
    const items = billItems([
      order(1, [item("Margherita", 1, 600), item("Coca Cola", 2, 250, { section: BIBITE })]),
      order(2, [
        item("Margherita", 2, 600, { paidQuantity: 1 }),
        item("Margherita", 1, 600, { modifiers: [{ name: "Mozzarella", quantity: 1, removed: true }] }),
      ]),
      order(3, [item("Diavola", 1, 700)], true),
    ]);
    expect(
      items.map((i) => [i.name, i.quantity, i.lineTotalCents, i.paidQuantity, i.modifiers.length]),
    ).toEqual([
      ["Margherita", 3, 1800, 1, 0],
      ["Coca Cola", 2, 500, 0, 0],
      ["Margherita", 1, 600, 0, 1],
    ]);
    expect(items[0]!.ids).toHaveLength(2);
  });

  it("«Comanda»: divisa come la stampa, antipasti prima, poi pizze e bibite", () => {
    const sections = billSections(
      billItems([
        order(1, [
          item("Coca Cola", 2, 250, { section: BIBITE }),
          item("Margherita", 2, 600),
          item("Cuddiruni rosso", 1, 400, { asStarter: true, section: { name: "ANTIPASTI", position: -1 } }),
        ]),
        order(2, [
          item("Diavola", 1, 700, { section: { name: "Pizze", position: 4 } }),
          item("Coperto a mano", 1, 100, { section: null }),
        ]),
      ]),
    );
    expect(sections.map((s) => [s.name, s.quantity, s.totalCents, s.items.map((i) => i.name)])).toEqual([
      ["ANTIPASTI", 1, 400, ["Cuddiruni rosso"]],
      ["PIZZE", 3, 1900, ["Margherita", "Diavola"]],
      ["Bibite", 2, 500, ["Coca Cola"]],
      ["Altro", 1, 100, ["Coperto a mano"]],
    ]);
  });
});
