import type { StaffMenuDTO } from "@lepalme/types";
import { describe, expect, it } from "vitest";
import {
  addFamily,
  addFreeLine,
  addLines,
  addProduct,
  draftFrom,
  dropOne,
  duplicateLine,
  emptyDraft,
  hasMeal,
  indexProducts,
  lastLineOf,
  lineKind,
  lineName,
  menuFor,
  onHalf,
  parseChange,
  parseEuro,
  pickupIso,
  shownLine,
  totals,
  withKey,
  type Draft,
} from "./draft";

const margherita = {
  id: "p-margherita",
  name: "Margherita",
  description: null,
  priceCents: 550,
  takeawayPriceCents: null,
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
    {
      id: "v-piccola",
      name: "Vaschetta piccola",
      priceCents: 200,
      takeawayPriceCents: null,
      isAvailable: true,
    },
    { id: "v-cestino", name: "Cestino", priceCents: 600, takeawayPriceCents: null, isAvailable: true },
  ],
  ingredients: [],
};
const menu: StaffMenuDTO = {
  categories: [{ id: "c1", name: "Pizze", ticketSection: "PIZZE", products: [margherita, patatine] }],
  rooms: [{ id: "r1", name: "Sala 1", tables: [{ id: "t5", label: "5", seats: null, isActive: true }] }],
  coverChargeCents: 150,
  openTabs: [],
  pizzaExtras: [],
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

  it("«Elimina» dal menu toglie l'ultima aggiunta di quel prodotto, «Modifica» apre quella", () => {
    let d = emptyDraft(menu);
    d = addProduct(d, margherita, null).draft;
    d = { ...d, lines: d.lines.map((l) => ({ ...l, removed: ["Pomodoro"] })) };
    d = addProduct(d, patatine, "v-cestino").draft;
    d = addProduct(d, margherita, null).draft;
    d = addProduct(d, margherita, null).draft;
    expect(lastLineOf(d, "p-margherita")).toMatchObject({ quantity: 2, removed: [] });
    d = dropOne(d, "p-margherita");
    expect(d.lines.map((l) => [l.productId, l.quantity])).toEqual([
      ["p-margherita", 1],
      ["p-patatine", 1],
      ["p-margherita", 1],
    ]);
    d = dropOne(dropOne(d, "p-margherita"), "p-margherita");
    expect(d.lines.map((l) => l.productId)).toEqual(["p-patatine"]);
    expect(dropOne(d, "p-margherita")).toBe(d);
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

  it("cambio: vale finché la comanda va a quel conto", () => {
    const change = {
      tabId: "tab-1",
      tableId: "t5",
      label: "Sala 1 · Tavolo 5",
      lines: [{ itemId: "i1", quantity: 1, name: "Margherita", cents: 500 }],
    };
    const atTable = {
      ...emptyDraft(menu),
      mode: "TABLE" as const,
      tableId: "t5",
      idempotencyKey: "k1",
      change,
    };
    expect(draftFrom(JSON.stringify(atTable), menu).change).toEqual(change);
    // Another table (or takeaway) chosen: a comanda of its own, no longer a change.
    expect(draftFrom(JSON.stringify({ ...atTable, tableId: null }), menu).change).toBeNull();
    expect(draftFrom(JSON.stringify({ ...atTable, mode: "TAKEAWAY" }), menu).change).toBeNull();
    // A takeaway change goes with its own tab.
    const takeaway = { ...change, tabId: "tab-2", tableId: null };
    const away = {
      ...emptyDraft(menu),
      mode: "TAKEAWAY" as const,
      tabId: "tab-2",
      idempotencyKey: "k2",
      change: takeaway,
    };
    expect(draftFrom(JSON.stringify(away), menu).change).toEqual(takeaway);
    expect(draftFrom(JSON.stringify({ ...away, tabId: null }), menu).change).toBeNull();
    // What Conti aperti hands over: broken or empty, nothing.
    expect(parseChange(JSON.stringify(change))).toEqual(change);
    expect(parseChange("{")).toBeNull();
    expect(parseChange(JSON.stringify({ ...change, lines: [] }))).toBeNull();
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

describe("pizze e prezzi d'asporto", () => {
  const capricciosa = { ...margherita, id: "p-capricciosa", name: "Capricciosa", priceCents: 700 };
  const te = { ...margherita, id: "p-te", name: "Tè alla pesca", priceCents: 200, takeawayPriceCents: 180 };
  const full: StaffMenuDTO = {
    ...menu,
    categories: [
      { id: "c1", name: "Pizze", ticketSection: "PIZZE", products: [margherita, capricciosa] },
      { id: "c2", name: "Bibite", ticketSection: "BIBITE", products: [te] },
    ],
  };

  it("mezza e mezza costa la metà più cara; la familiare le due metà + 2 euro + aggiunte", () => {
    const products = indexProducts(full);
    let d = addProduct(emptyDraft(full), margherita, null).draft;
    d = { ...d, lines: d.lines.map((l) => ({ ...l, half: "p-capricciosa" })) };
    expect(totals(d, products, 0).itemsCents).toBe(700);
    expect(lineName(d.lines[0]!, margherita, products)).toBe("Margherita / Capricciosa");
    d = {
      ...d,
      lines: d.lines.map((l) => ({
        ...l,
        family: true,
        extras: [{ name: "Bufala", priceCents: 150, quantity: 1 }],
      })),
    };
    expect(totals(d, products, 0).itemsCents).toBe(550 + 700 + 200 + 150);
    // A pizza with a half (or familiare) is not merged with the next plain one.
    d = addProduct(d, margherita, null).draft;
    expect(d.lines).toHaveLength(2);
  });

  it("«Pizza familiare»: due metà con le loro aggiunte, prezzo delle metà + 2 euro + aggiunte", () => {
    const products = indexProducts(full);
    const patatine = { name: onHalf("Patatine", "Margherita"), priceCents: 100, quantity: 1 };
    expect(patatine.name).toBe("Patatine · metà Margherita");
    const first = addFamily(emptyDraft(full), {
      productId: "p-margherita",
      half: "p-capricciosa",
      extras: [patatine],
    });
    let d = first.draft;
    const line = d.lines.find((l) => l.key === first.key)!;
    expect(lineName(line, margherita, products)).toBe("Margherita / Capricciosa");
    expect(lineKind(line)).toBe("Familiare · metà e metà");
    expect(totals(d, products, 0).itemsCents).toBe(550 + 700 + 200 + 100);
    // One pizza only: twice its price + 2 euro. Never merged with the plain one, nor dropped by
    // the swipe on the Margherita row.
    d = addFamily(d, { productId: "p-margherita", half: "p-margherita", extras: [] }).draft;
    expect(d.lines[1]!.half).toBeNull();
    expect(totals(d, products, 0).itemsCents).toBe(1550 + 550 * 2 + 200);
    d = addProduct(d, margherita, null).draft;
    expect(d.lines).toHaveLength(3);
    expect(lastLineOf(d, "p-margherita")!.family).toBeFalsy();
    expect(dropOne(dropOne(d, "p-margherita"), "p-margherita").lines).toHaveLength(2);
  });

  it("«Scrivi la comanda»: la stessa pizza semplice si somma, quella cambiata va sotto", () => {
    let d = addProduct(emptyDraft(full), margherita, null).draft;
    const plain = {
      productId: "p-margherita",
      variantId: null,
      quantity: 2,
      removed: [],
      extras: [],
      notes: "",
    };
    d = addLines(d, [plain, { ...plain, quantity: 1, removed: ["Pomodoro"] }]);
    expect(d.lines.map((l) => [l.quantity, l.removed])).toEqual([
      [3, []],
      [1, ["Pomodoro"]],
    ]);
    expect(new Set(d.lines.map((l) => l.key)).size).toBe(2);
  });

  it("«Cuddiruni (Rosso o Bianco)» fatto rosso si legge «Cuddiruni rosso», come sulla comanda", () => {
    const cuddiruni = { ...margherita, id: "p-cuddiruni", name: "Cuddiruni (Rosso o Bianco)" };
    let d = addProduct(emptyDraft(full), cuddiruni, null).draft;
    const funghi = { name: "Funghi", priceCents: 100, quantity: 1 };
    d = {
      ...d,
      lines: d.lines.map((l) => ({ ...l, extras: [{ name: "Rosso", priceCents: 0, quantity: 1 }, funghi] })),
    };
    expect(shownLine(d.lines[0]!, cuddiruni)).toEqual({ name: "Cuddiruni rosso", extras: [funghi] });
  });

  it("da asporto il menu ha i prezzi d'asporto", () => {
    const away = menuFor(full, false);
    expect(indexProducts(away).get("p-te")!.priceCents).toBe(180);
    expect(indexProducts(away).get("p-margherita")!.priceCents).toBe(550);
    expect(menuFor(full, true)).toBe(full);
    // A pizza in the comanda: the drinks are "servito".
    expect(hasMeal(addProduct(emptyDraft(full), margherita, null).draft, full)).toBe(true);
    expect(hasMeal(addProduct(emptyDraft(full), te, null).draft, full)).toBe(false);
  });
});
