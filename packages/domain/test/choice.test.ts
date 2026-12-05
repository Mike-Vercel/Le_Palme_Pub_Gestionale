import { describe, expect, it } from "vitest";
import { withChoice } from "../src/choice";

const extra = (name: string, unitPriceCents = 0, quantity = 1) => ({ name, quantity, unitPriceCents });

describe("la scelta al posto delle parentesi", () => {
  it("«Cuddiruni (Rosso o Bianco)» fatto rosso si chiama «Cuddiruni rosso»", () => {
    expect(withChoice("Cuddiruni (Rosso o Bianco)", [extra("Rosso")])).toEqual({
      name: "Cuddiruni rosso",
      modifiers: [],
    });
    expect(withChoice("4 Formaggi (Rossa o Bianca)", [extra("Rossa")]).name).toBe("4 Formaggi rossa");
  });

  it("anche metà e metà, e le altre aggiunte restano", () => {
    const funghi = extra("Funghi", 100);
    expect(withChoice("Cuddiruni (Rosso o Bianco)", [funghi, extra("Metà rosso e metà bianco")])).toEqual({
      name: "Cuddiruni metà rosso e metà bianco",
      modifiers: [funghi],
    });
  });

  it("senza la scelta, o con parentesi che non sono una scelta, il nome resta", () => {
    expect(withChoice("Cuddiruni (Rosso o Bianco)", [extra("Funghi", 100)]).name).toBe(
      "Cuddiruni (Rosso o Bianco)",
    );
    expect(withChoice("Patatine (grandi)", [extra("Grandi")]).name).toBe("Patatine (grandi)");
    // Left out is never the choice.
    expect(withChoice("Panino (Pollo o Salsiccia)", [{ name: "Pollo", removed: true }]).name).toBe(
      "Panino (Pollo o Salsiccia)",
    );
  });

  it("la scelta gratis vince su un'aggiunta che si paga, e ogni metà ha la sua", () => {
    const salsiccia = extra("Salsiccia", 150);
    expect(withChoice("Panino (Pollo o Salsiccia)", [salsiccia, extra("Pollo")])).toEqual({
      name: "Panino pollo",
      modifiers: [salsiccia],
    });
    expect(
      withChoice("4 Formaggi (Rossa o Bianca) / Cuddiruni (Rosso o Bianco)", [
        extra("Bianca"),
        extra("Rosso"),
      ]).name,
    ).toBe("4 Formaggi bianca / Cuddiruni rosso");
  });
});
