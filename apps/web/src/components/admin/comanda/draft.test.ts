import type { StaffMenuDTO } from "@lepalme/types";
import { describe, expect, it } from "vitest";
import {
  addFreeLine,
  addProduct,
  draftFrom,
  duplicateLine,
  emptyDraft,
  indexProducts,
  parseEuro,
  pickupIso,
  totals,
  withKey,
  type Draft,
} from "./draft";

const margherita = {
  id: "p-margherita",
  name: "Margherita",
  description: null,
  priceCents: 550,
  variants: [],
  ingredients: ["Pomodoro", "Mozzarella fior di latte"],
  options: [],
  tags: [],
  isAvailable: true,
};
const patatine = {
  ...margherita,
  id: "p-patatine",
  name: "Patatine fritte",
  priceCents: 200,
  variants: [
    { id: "v-piccola", name: "Vaschetta piccola", priceCents: 200, isAvailable: true },
    { id: "v-cestino", name: "Cestino", priceCents: 600, isAvailable: true },
  ],
  ingredients: [],
};
const menu: StaffMenuDTO = {
  categories: [{ id: "c1", name: "Pizze", ticketSection: "PIZZE", products: [margherita, patatine] }],
  rooms: [{ id: "r1", name: "Sala 1", tables: [{ id: "t5", label: "5", seats: null, isActive: true }] }],
  coverChargeCents: 150,
  openTabs: [],
};

describe("comanda dal telefono", () => {
  it("unisce i prodotti uguali, tiene separati quelli modificati", () => {
    let d = emptyDraft(menu);
    d = addProduct(d, margherita, null).draft;
    d = addProduct(d, margherita, null).draft;
    expect(d.lines).toHaveLength(1);
    expect(d.lines[0]!.quantity).toBe(2);
    d = { ...d, lines: d.lines.map((l) => ({ ...l, removed: ["Pomodoro"] })) };
    d = addProduct(d, margherita, null).draft;
    expect(d.lines.map((l) => l.quantity)).toEqual([2, 1]);
    d = addProduct(d, patatine, "v-cestino").draft;
    d = duplicateLine(d, d.lines[0]!.key);
    expect(d.lines.map((l) => [l.productId, l.quantity, l.removed])).toEqual([
      ["p-margherita", 2, ["Pomodoro"]],
      ["p-margherita", 1, ["Pomodoro"]],
      ["p-margherita", 1, []],
      ["p-patatine", 1, []],
    ]);
  });

  it("calcola prodotti, aggiunte e coperto", () => {
    let d: Draft = { ...emptyDraft(menu), tableId: "t5", covers: 3 };
    d = addProduct(d, margherita, null).draft;
    d = {
      ...d,
      lines: d.lines.map((l) => ({
        ...l,
        quantity: 2,
        extras: [{ name: "Mozzarella", priceCents: 100, quantity: 1 }],
      })),
    };
    d = addProduct(d, patatine, "v-cestino").draft;
    const sum = totals(d, indexProducts(menu), menu.coverChargeCents);
    expect(sum).toEqual({ itemsCents: 2 * 650 + 600, coversCents: 450, totalCents: 2350, count: 3 });
    // Takeaway: no coperto.
    expect(totals({ ...d, mode: "TAKEAWAY" }, indexProducts(menu), 150).coversCents).toBe(0);
  });

  it("usa il prezzo corretto a mano, con le aggiunte sopra", () => {
    let d = addProduct(emptyDraft(menu), margherita, null).draft;
    d = {
      ...d,
      lines: d.lines.map((l) => ({
        ...l,
        quantity: 2,
        priceCents: 700,
        extras: [{ name: "Funghi", priceCents: 100, quantity: 1 }],
      })),
    };
    expect(totals(d, indexProducts(menu), 0).itemsCents).toBe(2 * 800);
    // A corrected line is not merged with the next plain one.
    d = { ...d, lines: d.lines.map((l) => ({ ...l, extras: [] })) };
    d = addProduct(d, margherita, null).draft;
    expect(d.lines.map((l) => [l.quantity, l.priceCents ?? null])).toEqual([
      [2, 700],
      [1, null],
    ]);
  });

  it("aggiunge una riga scritta a mano e la conserva al ricaricamento", () => {
    let d = addProduct(withKey(emptyDraft(menu)), margherita, null).draft;
    d = addFreeLine(d, { name: " Pizza al metro ", priceCents: 1500, quantity: 2, categoryId: "c1" }).draft;
    expect(d.lines[1]).toMatchObject({
      productId: null,
      name: "Pizza al metro",
      priceCents: 1500,
      quantity: 2,
    });
    expect(totals(d, indexProducts(menu), 0).itemsCents).toBe(550 + 3000);
    // Saved and read back: the line stays; a section gone from the menu leaves it to the till.
    const saved = JSON.stringify({
      ...d,
      lines: [...d.lines, { ...d.lines[1]!, key: "x", categoryId: "gone" }],
    });
    const back = draftFrom(saved, menu);
    expect(back.lines.map((l) => [l.productId, l.categoryId ?? null])).toEqual([
      ["p-margherita", null],
      [null, "c1"],
      [null, null],
    ]);
  });

  it("dà una chiave alla comanda una volta sola", () => {
    const d = withKey(emptyDraft(menu));
    expect(d.idempotencyKey).toMatch(/^cmd_/);
    expect(withKey(d).idempotencyKey).toBe(d.idempotencyKey);
  });

  it("legge i prezzi scritti a mano", () => {
    expect(parseEuro("1,50")).toBe(150);
    expect(parseEuro("2")).toBe(200);
    expect(parseEuro(" 0.5 € ")).toBe(50);
    expect(parseEuro("")).toBe(0);
    expect(parseEuro("abc")).toBeNull();
    expect(parseEuro("1,555")).toBeNull();
  });

  it("mette l'ora del ritiro oggi, o domani se è già passata da più di un'ora", () => {
    const now = new Date(2026, 11, 4, 21, 0);
    expect(new Date(pickupIso("21:30", now)!).getDate()).toBe(4);
    expect(new Date(pickupIso("20:30", now)!).getDate()).toBe(4);
    expect(new Date(pickupIso("00:30", now)!).getDate()).toBe(5);
    expect(pickupIso("", now)).toBeNull();
  });
});
