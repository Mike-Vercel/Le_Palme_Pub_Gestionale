import { readFileSync } from "node:fs";
import type { StaffMenuDTO } from "@lepalme/types";
import { describe, expect, it } from "vitest";
import { indexProducts, ownPriceOf, unitCents } from "./draft";
import { fold, parseQuick } from "./quick";

/** The pub's menu as transcribed (data/lepalme/menu.json), shaped as the phone receives it. */
interface Source {
  optionGroups: {
    id: string;
    name: string;
    minSelect?: number;
    maxSelect: number;
    categories?: string[];
    products?: string[];
    options: { name: string; priceCents: number }[];
  }[];
  categories: {
    id: string;
    name: string;
    ticketSection: string;
    products: {
      id: string;
      name: string;
      description: string | null;
      priceCents: number;
      variants: { name: string; priceCents: number }[];
      optionGroups?: string[];
    }[];
  }[];
}
const source = JSON.parse(
  readFileSync(new URL("../../../../../../packages/db/data/lepalme/menu.json", import.meta.url), "utf8"),
) as Source;
const ingredientsOf = (d: string | null) =>
  d
    ? d
        .split(" · ")
        .at(-1)!
        .replace(/\([^)]*\)/g, "")
        .replace(/^(focaccia|schiacciata) con /i, "")
        .replace(/\.$/, "")
        .split(/,\s*/)
        .map((s) => s.trim())
        .filter((s) => s.length > 1 && s.length <= 40)
        .map((s) => s[0]!.toUpperCase() + s.slice(1))
    : [];
const id = (name: string) => `p-${fold(name).replace(/[^a-z0-9]+/g, "-")}`;
const menu: StaffMenuDTO = {
  categories: source.categories.map((c) => ({
    id: c.id,
    name: c.name,
    ticketSection: c.ticketSection,
    products: c.products.map((p) => ({
      id: id(p.name),
      name: p.name,
      description: p.description,
      priceCents: p.priceCents,
      takeawayPriceCents: null,
      variants: p.variants.map((v, i) => ({
        id: `${id(p.name)}-v${i}`,
        name: v.name,
        priceCents: v.priceCents,
        takeawayPriceCents: null,
        isAvailable: true,
      })),
      ingredients: ingredientsOf(p.description),
      options: source.optionGroups
        .filter(
          (g) =>
            p.optionGroups?.includes(g.id) ||
            g.categories?.includes(c.id) ||
            g.products?.includes(`${c.id}/${p.id}`),
        )
        .map((g) => ({
          id: g.id,
          name: g.name,
          minSelect: g.minSelect ?? 0,
          maxSelect: g.maxSelect,
          bar: g.id === "aggiunte-bar",
          options: g.options.map((o, i) => ({ id: `${g.id}-${i}`, isAvailable: true, ...o })),
        })),
      tags: [],
      isAvailable: true,
    })),
  })),
  rooms: [],
  coverChargeCents: 150,
  openTabs: [],
  pizzaExtras: [
    { name: "Patatine", priceCents: 150 },
    { name: "Salame piccante", priceCents: null },
    { name: "Prosciutto crudo", priceCents: null },
    { name: "Prosciutto cotto", priceCents: null },
    { name: "Bufala", priceCents: null },
    { name: "Funghi", priceCents: null },
    { name: "Wurstel", priceCents: null },
  ],
};
const products = indexProducts(menu);
const read = (text: string) => parseQuick(text, menu);
const only = (text: string) => {
  const { lines } = read(text);
  expect(lines).toHaveLength(1);
  return lines[0]!;
};

describe("scrivi la comanda come un messaggio", () => {
  it("familiare a due gusti: aggiunte e cose tolte su ciascuna metà, anche scritto di fretta", () => {
    const { line, doubts } = only("1 famialire 1/2 margherita con wurstel e 1/2 capricciosa - carciofi");
    expect(line).toEqual({
      productId: id("Margherita"),
      variantId: null,
      quantity: 1,
      half: id("Capricciosa"),
      family: true,
      extras: [{ name: "Wurstel · metà Margherita", priceCents: 100, quantity: 1 }],
      removed: ["Carciofi · metà Capricciosa"],
      notes: "",
    });
    expect(doubts).toEqual([]);
    // Margherita 5 + Capricciosa 8 + 2 the familiare + 1 the würstel.
    const product = products.get(line!.productId!);
    expect(unitCents({ ...line!, key: "k" }, product, products)).toBe(1600);
  });

  it("«1 margherria nemale» è una margherita normale; «+ patatine» va sopra", () => {
    expect(only("1 margherria nemale").line).toMatchObject({
      productId: id("Margherita"),
      quantity: 1,
      half: null,
      extras: [],
      notes: "",
    });
    expect(only("1 margherria nemale").line!.family).toBeUndefined();
    expect(only("1 margherita + patatine").line!.extras).toEqual([
      { name: "Patatine", priceCents: 150, quantity: 1 },
    ]);
  });

  it("più piatti su una riga, numeri in lettere, una virgola fra i piatti", () => {
    const { lines } = read("due coca e 1 fanta\nmargherita, patatine grandi");
    expect(lines.map((l) => [l.line!.productId, l.line!.quantity])).toEqual([
      [id("Coca Cola"), 2],
      [id("Fanta"), 1],
      [id("Margherita"), 1],
      [id("Patatine fritte"), 1],
    ]);
    expect(lines[3]!.line!.variantId).toBe(`${id("Patatine fritte")}-v1`);
    // "…con salame, funghi": still additions; "…, coca": another dish.
    expect(only("margherita con salame, funghi").line!.extras.map((e) => e.name)).toEqual([
      "Salame piccante",
      "Funghi",
    ]);
    expect(read("margherita con patatine, coca").lines.map((l) => l.line!.productId)).toEqual([
      id("Margherita"),
      id("Coca Cola"),
    ]);
  });

  it("«familiare romana e margherita + patatine»: le patatine su tutta la pizza", () => {
    const { line } = only("familiare romana e margherita + patatine");
    expect(line).toMatchObject({ productId: id("Romana"), half: id("Margherita"), family: true });
    expect(line!.extras.map((e) => e.name)).toEqual(["Patatine"]);
    // Without "familiare": two pizzas; with "/": half and half.
    expect(read("margherita e capricciosa").lines).toHaveLength(2);
    const half = only("margherita/diavola").line!;
    expect(half).toMatchObject({ productId: id("Margherita"), half: id("Diavola") });
    expect(half.family).toBeUndefined();
  });

  it("formati, scelte, antipasto, senza, bianca", () => {
    const fries = only("2 patatine grandi").line!;
    expect(fries).toMatchObject({
      productId: id("Patatine fritte"),
      quantity: 2,
      variantId: `${id("Patatine fritte")}-v1`,
    });
    expect(only("4 formaggi bianca").line).toMatchObject({
      productId: id("4 Formaggi (Rossa o Bianca)"),
      quantity: 1,
      extras: [{ name: "Bianca", priceCents: 0, quantity: 1 }],
    });
    expect(only("2 quattro gusti").line).toMatchObject({ productId: id("4 Gusti"), quantity: 2 });
    expect(only("1 cuddiruni rosso").line!.extras.map((e) => e.name)).toEqual(["Rosso"]);
    expect(only("1 cuddiruni").doubts.join()).toMatch(/manca rosso o bianco/);
    expect(only("gin tonic bombay").line!.variantId).toBe(`${id("Gin Tonic")}-v2`);
    expect(only("margherita come antipasto senza mozzarella").line).toMatchObject({
      asStarter: true,
      removed: ["Mozzarella fior di latte"],
    });
    expect(only("napoli bianca").line!.removed).toEqual(["Pomodoro"]);
    // The size among the words of the name, the bigger of two bottles.
    expect(only("1 cestino patatine").line).toMatchObject({
      productId: id("Patatine fritte"),
      variantId: `${id("Patatine fritte")}-v2`,
    });
    expect(only("3 birre moretti grandi").line).toMatchObject({ productId: id("Moretti 66cl"), quantity: 3 });
    // A word written right beats a typo: spritz is not Sprite.
    const spritz = only("2 spritz");
    expect(spritz.line!.productId).toBe(id("Aperol Spritz"));
    expect(spritz.doubts.join()).toMatch(/o forse Campari Spritz/);
  });

  it("una riga che comincia con + o senza va sul piatto di prima", () => {
    const { line } = only("1 diavola\n- tabasco\n+ bufala");
    expect(line).toMatchObject({ productId: id("Diavola"), removed: ["Tabasco"] });
    expect(line!.extras.map((e) => e.name)).toEqual(["Bufala"]);
  });

  it("«2 capricciose (1 senza pomodoro)»: una capricciosa, e una senza pomodoro", () => {
    const split = (text: string) =>
      read(text).lines.map((l) => [l.line!.productId, l.line!.quantity, l.line!.removed, l.doubts]);
    const capricciose = [
      [id("Capricciosa"), 1, [], []],
      [id("Capricciosa"), 1, ["Pomodoro"], []],
    ];
    expect(split("2 capricciose (1 senza pomodoro)")).toEqual(capricciose);
    expect(split("2 capricciose, una senza pomodoro")).toEqual(capricciose);
    expect(split("2 capricciose di cui 1 senza pomodoro")).toEqual(capricciose);
    expect(split("2 capricciose\n1 senza pomodoro")).toEqual(capricciose);
    // Each one changed its own way; what is on all of them stays on all of them.
    const { lines } = read("3 margherite con patatine (1 senza mozzarella, 1 con funghi), 2 coca");
    expect(
      lines.map((l) => [
        l.line!.productId,
        l.line!.quantity,
        l.line!.removed,
        l.line!.extras.map((e) => e.name),
      ]),
    ).toEqual([
      [id("Margherita"), 1, [], ["Patatine"]],
      [id("Margherita"), 1, ["Mozzarella fior di latte"], ["Patatine"]],
      [id("Margherita"), 1, [], ["Patatine", "Funghi"]],
      [id("Coca Cola"), 2, [], []],
    ]);
    // On one pizza only: that same pizza.
    expect(split("1 capricciosa (1 senza pomodoro)")).toEqual([[id("Capricciosa"), 1, ["Pomodoro"], []]]);
  });

  it("i ripieni della schiacciata ai loro prezzi, anche se non obbligatori", () => {
    // The owner's "Ripieni": optional, Salsiccia at € 2; the pizzas' salsiccia is learned at € 1.
    const ripieni = {
      id: "ripieni",
      name: "Ripieni",
      minSelect: 0,
      maxSelect: 10,
      bar: false,
      options: [
        { id: "r-1", name: "Salsiccia", priceCents: 200, isAvailable: true },
        { id: "r-2", name: "Rucola", priceCents: 150, isAvailable: true },
      ],
    };
    const owner: typeof menu = {
      ...menu,
      categories: menu.categories.map((c) => ({
        ...c,
        products: c.products.map((p) => (p.name === "Schiacciata" ? { ...p, options: [ripieni] } : p)),
      })),
      pizzaExtras: [{ name: "Salsiccia", priceCents: 100 }, ...menu.pizzaExtras],
    };
    const { lines } = parseQuick("schiacciata + salsiccia e rucola\nmargherita + salsiccia", owner);
    expect(lines[0]!.line!.extras).toEqual([
      { name: "Salsiccia", priceCents: 200, quantity: 1 },
      { name: "Rucola", priceCents: 150, quantity: 1 },
    ]);
    // On a pizza without ripieni, the toppings' price.
    expect(lines[1]!.line!.extras).toEqual([{ name: "Salsiccia", priceCents: 100, quantity: 1 }]);
    const schiacciata = indexProducts(owner).get(id("Schiacciata"));
    expect(ownPriceOf(schiacciata, " salsiccia ")).toBe(200);
    expect(ownPriceOf(schiacciata, "Patatine")).toBeNull();
    // The bar's additions are never a pizza's own.
    expect(ownPriceOf(products.get(id("Gin Tonic")), "Disaronno")).toBeNull();
  });

  it("«+ 3 wurstel interi - mozzarella (in metà pizza)»: quanti, e detto come è scritto", () => {
    const { line, doubts } = only("1 capricciosa + 3 wurstel interi - mozzarella (in metà pizza)");
    expect(line).toMatchObject({
      productId: id("Capricciosa"),
      quantity: 1,
      half: null,
      extras: [{ name: "Wurstel interi", priceCents: 100, quantity: 3 }],
      removed: ["Mozzarella in metà pizza"],
      notes: "",
    });
    expect(doubts).toEqual([]);
    // Without the accent, with "3x", or "e 2 …" among the additions: still how many of them.
    expect(only("capricciosa - mozzarella in meta pizza").line!.removed).toEqual([
      "Mozzarella in metà pizza",
    ]);
    expect(only("1 margherita + 3x wurstel").line).toMatchObject({
      quantity: 1,
      extras: [{ name: "Wurstel", priceCents: 100, quantity: 3 }],
    });
    expect(only("margherita con funghi e 2 wurstel").line!.extras).toEqual([
      { name: "Funghi", priceCents: 100, quantity: 1 },
      { name: "Wurstel", priceCents: 100, quantity: 2 },
    ]);
    expect(only("margherita + wurstel x2").line!.quantity).toBe(2);
    // A pizza named after "metà" is still half and half.
    expect(only("1/2 margherita + wurstel e metà capricciosa").line).toMatchObject({
      productId: id("Margherita"),
      half: id("Capricciosa"),
    });
  });

  it("i dubbi si dicono, quello che non c'è resta fuori", () => {
    expect(only("una birra moretti").doubts.join()).toMatch(/Moretti 66cl/);
    expect(only("pizza al cioccolato").line).toBeNull();
    expect(only("xyz qualcosa").line).toBeNull();
    expect(only("margherita con nduja").doubts.join()).toMatch(/Nduja: aggiunta nuova, a € 1,00/);
    // On a drink the lemon is free.
    const beer = only("moretti 66 cl + limone");
    expect(beer.line).toMatchObject({
      productId: id("Moretti 66cl"),
      extras: [{ name: "Limone", priceCents: 0, quantity: 1 }],
    });
    expect(beer.doubts.join()).toMatch(/Limone: aggiunta nuova, gratis/);
  });

  it("coperti, tavolo, asporto e note", () => {
    const order = read("4 coperti\ntavolo 12\nnota: prima le bibite\n1 margherita");
    expect(order).toMatchObject({ covers: 4, table: "12", notes: ["prima le bibite"] });
    expect(order.lines).toHaveLength(1);
    expect(read("asporto Mario Rossi 20:30").takeaway).toEqual({ name: "Mario Rossi", pickupTime: "20:30" });
    expect(read("da asporto per luca alle 21").takeaway).toEqual({ name: "Luca", pickupTime: "21:00" });
  });
});
