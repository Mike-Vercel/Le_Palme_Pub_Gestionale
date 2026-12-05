import { pizzaHalves, withChoice } from "@lepalme/domain";

/**
 * Changes the staff make to a dish when taking an order, stored as order item modifiers without a
 * catalog option: "Aggiunte" (extra ingredients, priced by the waiter) and "Senza" (left out, free).
 */
export const ADDED_GROUP = "Aggiunte";
export const REMOVED_GROUP = "Senza";

interface StoredModifier {
  name: string;
  quantity: number;
  groupName: string;
  unitPriceCents?: number;
}

/**
 * An order line as the staff read it, on tickets and screens: the choice in the name ("Cuddiruni
 * (Rosso o Bianco)" made rosso is "Cuddiruni rosso"), the other modifiers under it.
 */
export function shownLine(name: string, modifiers: readonly StoredModifier[]) {
  return withChoice(name, modifiers.map(shownModifier));
}

/**
 * A pizza of two halves as the staff read it: each half with its choice and what goes on and off
 * it ("Cuddiruni bianco" + Carciofi), the rest on the whole pizza. Null when not two halves.
 */
export function halvesLine(name: string, modifiers: readonly StoredModifier[]) {
  return pizzaHalves(name, modifiers.map(shownModifier));
}

function shownModifier(m: StoredModifier) {
  return {
    name: m.name,
    quantity: m.quantity,
    unitPriceCents: m.unitPriceCents ?? 0,
    removed: m.groupName === REMOVED_GROUP,
  };
}
