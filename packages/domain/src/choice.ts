/**
 * Dishes named with their alternatives in brackets, "Cuddiruni (Rosso o Bianco)" or
 * "4 Formaggi (Rossa o Bianca)": once the choice is made the line reads "Cuddiruni rosso",
 * "4 Formaggi rossa", and the choice is not listed again under the dish. Shared by the tickets,
 * the bills and the phone.
 */

export interface ChoiceModifier {
  name: string;
  quantity?: number;
  /** An ingredient left out ("senza cipolla"): never a choice. */
  removed?: boolean;
  /** A choice is free: with two candidates, the free one wins over an extra that costs. */
  unitPriceCents?: number;
}

/** Brackets in a name, with the space before them: "Cuddiruni (Rosso o Bianco)". */
const BRACKETS = /\s*\(([^()]+)\)/g;

/** Lower case, no accents, words separated by one space: "Metà rossa" → "meta rossa". */
const plain = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** "Rosso" → "rosso" inside a name; "BBQ" stays as it is. */
const inName = (s: string) => (/^\p{Lu}\p{Ll}/u.test(s) ? s[0]!.toLowerCase() + s.slice(1) : s);

/**
 * The name with the choice in place of the brackets that list it, and the modifiers left to show.
 * A choice is a modifier (one, not left out) that names one of the alternatives: "Rosso", or
 * "Metà rosso e metà bianco". Names without such brackets, or without the choice, stay as they are.
 */
export function withChoice<M extends ChoiceModifier>(
  name: string,
  modifiers: readonly M[],
): { name: string; modifiers: M[] } {
  const left = [...modifiers];
  const merged = name.replace(BRACKETS, (whole, inside: string) => {
    const options = inside
      .split(/\s+o\s+|\s*[,/]\s*/i)
      .map(plain)
      .filter(Boolean);
    if (options.length < 2) return whole;
    const names = (m: M) => {
      const text = ` ${plain(m.name)} `;
      return !m.removed && (m.quantity ?? 1) === 1 && options.some((o) => text.includes(` ${o} `));
    };
    const candidates = left.filter(names);
    const choice = candidates.find((m) => !m.unitPriceCents) ?? candidates[0];
    if (!choice) return whole;
    left.splice(left.indexOf(choice), 1);
    return ` ${inName(choice.name.trim())}`;
  });
  return { name: merged, modifiers: left };
}
