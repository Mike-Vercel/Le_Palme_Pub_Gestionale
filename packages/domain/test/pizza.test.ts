import { describe, expect, it } from "vitest";
import {
  defaultServedCents,
  offHalfName,
  onHalfName,
  pizzaName,
  pizzaPriceCents,
  pizzaVariant,
  servedPriceCents,
} from "../src/pizza";

describe("prezzi servito / asporto", () => {
  it("al tavolo il prezzo servito, da asporto quello d'asporto (vuoto = uguale)", () => {
    const te = { priceCents: 200, takeawayPriceCents: 180 };
    expect(servedPriceCents(te, true)).toBe(200);
    expect(servedPriceCents(te, false)).toBe(180);
    expect(servedPriceCents({ priceCents: 100, takeawayPriceCents: null }, false)).toBe(100);
  });

  it("un prodotto con formati usa quello predefinito", () => {
    const amaro = {
      priceCents: 300,
      takeawayPriceCents: null,
      variants: [
        { priceCents: 300, takeawayPriceCents: 250, isDefault: false },
        { priceCents: 350, takeawayPriceCents: 300, isDefault: true },
      ],
    };
    expect(defaultServedCents(amaro, true)).toBe(350);
    expect(defaultServedCents(amaro, false)).toBe(300);
  });
});

describe("pizza mezza e mezza e familiare", () => {
  it("intera: il suo prezzo", () => {
    expect(pizzaPriceCents(500, null, false)).toBe(500);
  });

  it("mezza e mezza: la metà più cara", () => {
    expect(pizzaPriceCents(500, 700, false)).toBe(700);
    expect(pizzaPriceCents(700, 500, false)).toBe(700);
  });

  it("familiare: il doppio + 2 euro; mezza e mezza: le due metà + 2 euro", () => {
    expect(pizzaPriceCents(500, null, true)).toBe(1200);
    expect(pizzaPriceCents(500, 700, true)).toBe(1400);
  });

  it("nome e formato in comanda", () => {
    expect(pizzaName("Margherita", "Capricciosa")).toBe("Margherita / Capricciosa");
    expect(pizzaName("Margherita", null)).toBe("Margherita");
    expect(pizzaVariant(null, true, true)).toBe("Familiare · metà e metà");
    expect(pizzaVariant(null, false, false)).toBeNull();
    expect(onHalfName(" Patatine ", "Margherita")).toBe("Patatine · metà Margherita");
    expect(offHalfName("Patatine · metà Margherita")).toBe("Patatine");
    expect(offHalfName("Salame piccante")).toBe("Salame piccante");
  });
});
