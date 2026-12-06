import { onHalfName } from "@lepalme/domain";
import type { StaffMenuDTO, StaffMenuProductDTO } from "@lepalme/types";
import {
  DEFAULT_EXTRA_CENTS,
  MAX_QUANTITY,
  isDrinkSection,
  isPizzaSection,
  type DraftExtra,
  type DraftLine,
} from "./draft";

/**
 * "Scrivi la comanda": the order typed as a phone message, one dish per line —
 *
 *   1 familiare 1/2 margherita con wurstel e 1/2 capricciosa - carciofi
 *   1 margherita + patatine
 *   2 coca, 1 fanta
 *   4 coperti
 *
 * — read against the menu: quantities (also in words), typos and short words ("margherria",
 * "capri", "coca"), sizes and choices, the familiare and half and half, what goes on top ("con",
 * "+") and what is left out ("senza", "-", "no"). Nothing is guessed silently: a dish read with
 * doubt, a size or a price taken by default says so, and what is not on the menu stays out.
 */

type Product = StaffMenuProductDTO;
export type QuickDraftLine = Omit<DraftLine, "key">;

export interface QuickLine {
  /** The words it was read from. */
  text: string;
  /** null: nothing on the menu is called like that (or it is sold out). */
  line: QuickDraftLine | null;
  /** What to check: a guess, a size or a choice taken by default, an addition never priced. */
  doubts: string[];
}

export interface QuickOrder {
  lines: QuickLine[];
  /** "tavolo 5": the table's label, as written. */
  table: string | null;
  /** "4 coperti" */
  covers: number | null;
  /** "asporto Mario Rossi 20:30" */
  takeaway: { name: string; pickupTime: string } | null;
  /** "nota: prima le bibite" */
  notes: string[];
}

/** Read with no doubt from here up; below `MAYBE` it is not that dish. */
const SURE = 0.74;
const MAYBE = 0.6;

/* ------------------------------------------------------------------ words */

/** Lower case, without accents: "Würstel" → "wurstel", "metà" → "meta". */
export function fold(text: string): string {
  return text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

const NUMBERS: Record<string, string> = {
  due: "2",
  tre: "3",
  quattro: "4",
  cinque: "5",
  sei: "6",
  sette: "7",
  otto: "8",
  nove: "9",
  dieci: "10",
};
const ONE = new Set(["un", "uno", "una"]);
const STOP = new Set([
  "di",
  "del",
  "della",
  "dello",
  "dei",
  "delle",
  "al",
  "alla",
  "allo",
  "ai",
  "alle",
  "agli",
  "e",
  "ed",
  "o",
  "la",
  "il",
  "lo",
  "le",
  "i",
  "gli",
  "in",
  "a",
]);
/** Said before the name, often not part of it: "pizza margherita", "birra moretti". */
const FILLER = new Set(["pizza", "pizze", "birra", "birre", "bibita", "una", "un", "la", "il"]);
const HALF = new Set(["½", "meta", "mezza", "mezzo", "mezze", "meza"]);
const PLUS = new Set([
  "con",
  "+",
  "piu",
  "extra",
  "aggiungi",
  "aggiunta",
  "aggiunte",
  "doppia",
  "doppio",
  "doppie",
]);
const MINUS = new Set(["senza", "-", "no", "niente", "togli", "meno", "tranne"]);

/** The words of a line: "1/2" is one word (½), a lone dash means "senza", punctuation goes. */
function words(text: string): string[] {
  return fold(text)
    // "moretti 66 cl" is the Moretti 66cl.
    .replace(/\b(\d+)\s+(cl|ml|lt|gr|pz)\b/g, "$1$2")
    .replace(/\b1\s*\/\s*2\b/g, " ½ ")
    .replace(/½/g, " ½ ")
    .replace(/([a-z0-9])-(?=[a-z0-9])/g, "$1 ")
    .replace(/;/g, ",")
    .replace(/[+,/&-]/g, " $& ")
    .replace(/[^\p{L}\p{N}½+,/&\-\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => NUMBERS[w] ?? w);
}

const content = (ws: string[]) => ws.filter((w) => !STOP.has(w));

/** Edits from one word to the other (a swapped pair of letters is one). */
function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++) {
      let v = Math.min(
        d[i - 1]![j]! + 1,
        d[i]![j - 1]! + 1,
        d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
    }
  return d[a.length]![b.length]!;
}

/** How much a typed word is the menu's word: 1 the same, 0 another one. Typos allowed by length. */
function like(typed: string, word: string): number {
  if (typed === word) return 1;
  if (/\d/.test(typed) || /\d/.test(word)) return 0;
  // A word cut short: "capri", "coca", "marg".
  if (typed.length >= 4 && word.startsWith(typed)) return 0.85;
  const longest = Math.max(typed.length, word.length);
  const allowed = longest <= 4 ? 0 : longest <= 6 ? 1 : 2;
  const d = distance(typed, word);
  return d <= allowed ? 1 - d / longest : 0;
}

/** The typed words matched in order to the name's, each pair by how alike it is. */
function overlap(typed: string[], name: string[]): number {
  // In any order ("cestino patatine", "spritz aperol"): the most alike pairs first, each word once.
  const pairs = typed
    .flatMap((t, i) => name.map((n, j) => ({ i, j, s: like(t, n) })))
    .filter((p) => p.s > 0)
    .sort((x, y) => y.s - x.s);
  const usedTyped = new Set<number>();
  const usedName = new Set<number>();
  let sum = 0;
  for (const p of pairs) {
    if (usedTyped.has(p.i) || usedName.has(p.j)) continue;
    usedTyped.add(p.i);
    usedName.add(p.j);
    sum += p.s;
  }
  return sum;
}

/** 1: the name, all of it and nothing else. Half for the name's words found, half for the typed ones. */
function score(typed: string[], name: string[]): number {
  if (!typed.length || !name.length) return 0;
  const m = overlap(typed, name);
  return 0.5 * (m / name.length) + 0.5 * (m / typed.length);
}

/** "Bruschette Classiche (6pz)" → [bruschette classiche], [bruschette classiche 6pz]. */
function namesOf(name: string): string[][] {
  const full = content(words(name.replace(/[()]/g, " ")));
  const core = content(words(name.replace(/\([^)]*\)/g, " ")));
  const plain = core.filter((w) => !/^\d+(cl|pz|gr|g|ml|lt?)$/.test(w));
  const all = [full, core, plain].filter((n) => n.length);
  return all.filter((n, i) => all.findIndex((o) => o.join(" ") === n.join(" ")) === i);
}

function bestOf<T>(
  typed: string[],
  items: T[],
  name: (t: T) => string,
): { item: T; score: number; tie: T | null } | null {
  let best: { item: T; score: number; tie: T | null } | null = null;
  for (const item of items) {
    const s = Math.max(...namesOf(name(item)).map((n) => score(content(typed), n)));
    if (!best || s > best.score + 1e-9) best = { item, score: s, tie: null };
    // "Wurstel" and "Würstel" are the same.
    else if (Math.abs(s - best.score) < 1e-9 && fold(name(item)) !== fold(name(best.item))) best.tie ??= item;
  }
  return best;
}

/** The one whose whole name is among the words, said with more around it ("wurstel interi"). */
function wholeIn<T>(typed: string[], items: T[], name: (t: T) => string) {
  const said = content(typed);
  const whole = items.filter((item) => namesOf(name(item)).some((n) => overlap(said, n) / n.length >= 0.8));
  return whole.length ? bestOf(typed, whole, name) : null;
}

function capitalize(text: string): string {
  return text ? text[0]!.toUpperCase() + text.slice(1) : text;
}

/** Typed without the accent: said back with it. */
const ACCENTS: Record<string, string> = { meta: "metà", piu: "più", cosi: "così", gia: "già" };

/** Each word of a line as typed, accents included: "meta" → "metà". */
function spellingOf(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const w of text.toLowerCase().split(/[^\p{L}\p{N}]+/u)) if (w) out.set(fold(w), w);
  return out;
}

/**
 * The menu's name for the words that said it, the words around it kept as typed: "wurstel interi"
 * → "Wurstel interi", "mozzarella in meta pizza" → "Mozzarella in metà pizza".
 */
function phrase(ws: string[], name: string, m: Menu): string {
  let used: number[] = [];
  for (const n of namesOf(name)) {
    const mine = ws.flatMap((w, i) => (!STOP.has(w) && n.some((x) => like(w, x) > 0) ? [i] : []));
    if (mine.length > used.length) used = mine;
  }
  if (!used.length) return name;
  let before = ws.slice(0, used[0]);
  let after = ws.slice(used.at(-1)! + 1);
  while (before.length && STOP.has(before[0]!)) before = before.slice(1);
  while (after.length && STOP.has(after.at(-1)!)) after = after.slice(0, -1);
  if (!before.length && !after.length) return name;
  const own = before.length ? name[0]!.toLowerCase() + name.slice(1) : name;
  return capitalize([...asTyped(before, m), own, ...asTyped(after, m)].join(" "));
}

const asTyped = (ws: string[], m: Menu) =>
  ws.map((w) => {
    const typed = m.spelled.get(w);
    return typed && typed !== w ? typed : (ACCENTS[w] ?? w);
  });

/** "3 wurstel", "3x wurstel", "una mozzarella": how many, and the words after. */
function countOf(ws: string[]): { count: number; rest: string[] } {
  if (ws.length < 2) return { count: 1, rest: ws };
  const n = /^(?:(\d{1,2})x?|x(\d{1,2}))$/.exec(ws[0]!);
  if (n) return { count: Math.max(1, Number(n[1] ?? n[2])), rest: ws.slice(1) };
  return { count: 1, rest: ONE.has(ws[0]!) ? ws.slice(1) : ws };
}

/* ------------------------------------------------------------------ the menu */

interface Menu {
  products: { product: Product; names: string[][] }[];
  pizzas: { product: Product; names: string[][] }[];
  pizzaIds: Set<string>;
  /** Drinks: "+ limone", "+ ghiaccio" cost nothing. */
  drinkIds: Set<string>;
  byId: Map<string, Product>;
  toppings: StaffMenuDTO["pizzaExtras"];
  /** Every addition and ingredient: a word after a comma that is one of these is not a new dish. */
  onTop: string[][];
  /** The line being read, its words as typed ("meta" → "metà"). */
  spelled: Map<string, string>;
}

function menuOf(menu: StaffMenuDTO): Menu {
  const all = menu.categories.flatMap((c) =>
    c.products.map((product) => {
      const names = namesOf(product.name);
      // Also with its size: "cestino patatine" is the Patatine fritte, Cestino.
      const sized = product.variants.map((v) => [...names.at(-1)!, ...content(words(v.name))]);
      return { product, names: [...names, ...sized], pizza: isPizzaSection(c), drink: isDrinkSection(c) };
    }),
  );
  const pizzas = all.filter((p) => p.pizza && p.product.variants.length === 0);
  return {
    products: all,
    pizzas,
    pizzaIds: new Set(pizzas.map((p) => p.product.id)),
    drinkIds: new Set(all.filter((p) => p.drink).map((p) => p.product.id)),
    byId: new Map(all.map((p) => [p.product.id, p.product])),
    toppings: menu.pizzaExtras,
    onTop: [
      ...menu.pizzaExtras.map((t) => t.name),
      ...all.flatMap((p) => [
        ...p.product.ingredients,
        ...p.product.options.flatMap((g) => g.options.map((o) => o.name)),
      ]),
    ].flatMap(namesOf),
    spelled: new Map(),
  };
}

interface Found {
  product: Product;
  score: number;
  /** Words of the name taken from the start. */
  used: number;
  /** As likely as this one: worth a word on the summary. */
  tie: Product | null;
  /** All the ones as likely ("moretti": 33cl and 66cl). */
  ties: Product[];
}

/** The dish the words start with. */
function findProduct(ws: string[], pool: Menu["products"]): Found | null {
  let best: (Found & { taken: number }) | null = null;
  for (const { product, names } of pool) {
    let mine: { score: number; used: number; taken: number } | null = null;
    for (const name of names)
      for (let k = 1; k <= Math.min(ws.length, name.length + 2); k++) {
        const typed = content(ws.slice(0, k));
        // "pizza al cioccolato" is not the Pizza bruschetta: a word of its own must be in the name.
        if (!typed.some((w) => !FILLER.has(w) && name.some((n) => like(w, n) > 0))) continue;
        // A word written right beats a typo: "spritz" is the Aperol Spritz, not the Sprite.
        const exact = typed.filter((w) => name.includes(w)).length / typed.length;
        const s = score(typed, name) + 0.1 * exact;
        if (
          !mine ||
          s > mine.score + 1e-9 ||
          (Math.abs(s - mine.score) < 1e-9 && typed.length > mine.taken) ||
          (Math.abs(s - mine.score) < 1e-9 && typed.length === mine.taken && k < mine.used)
        )
          mine = { score: s, used: k, taken: typed.length };
      }
    if (!mine || mine.score < MAYBE) continue;
    const better =
      !best ||
      mine.score > best.score + 1e-9 ||
      (Math.abs(mine.score - best.score) < 1e-9 && mine.taken > best.taken);
    if (better) best = { product, ...mine, tie: null, ties: [] };
    else if (best && Math.abs(mine.score - best.score) < 1e-9 && mine.taken === best.taken) {
      best.tie ??= product;
      best.ties.push(product);
    }
  }
  return (
    best && { product: best.product, score: best.score, used: best.used, tie: best.tie, ties: best.ties }
  );
}

/* ------------------------------------------------------------------ one dish */

type Sign = "+" | "-";

function signOf(w: string): Sign | null {
  if (PLUS.has(w)) return "+";
  if (MINUS.has(w)) return "-";
  if (w.length >= 4 && (like(w, "senza") >= 0.8 || like(w, "niente") >= 0.8)) return "-";
  if (w.length >= 6 && like(w, "aggiungi") >= 0.75) return "+";
  return null;
}

const isFamily = (w: string) =>
  w === "fam" ||
  w.startsWith("famil") ||
  w.startsWith("famigl") ||
  like(w, "familiare") >= 0.75 ||
  like(w, "familiari") >= 0.75;
const isStarter = (w: string) => like(w, "antipasto") >= 0.8 || like(w, "antipasti") >= 0.8;
const isIgnored = (w: string) => ["normale", "normali", "intera", "intero"].some((n) => like(w, n) >= 0.7);

interface Item {
  found: Found;
  /** The words read as its name ("cestino patatine"): a size may be among them. */
  said: string[];
  /** Words after the name, before what goes on top: size, choice, notes. */
  rest: string[];
  mods: { sign: Sign; words: string[] }[];
  /** Another dish named after this one: the other half ("/", "&", "e") or a dish of its own. */
  next: { words: string[]; by: "slash" | "e" } | null;
}

function parseItem(ws: string[], pool: Menu["products"]): Item | null {
  let h = ws.findIndex((w) => w === "," || w === "/" || w === "&" || !!signOf(w));
  if (h < 0) h = ws.length;
  const head = ws.slice(0, h);
  let found = findProduct(head, pool);
  if (head.length > 1 && FILLER.has(head[0]!)) {
    const alt = findProduct(head.slice(1), pool);
    if (alt && (!found || alt.score > found.score)) found = { ...alt, used: alt.used + 1 };
  }
  if (!found) return null;
  const said = head.slice(0, found.used);
  let rest = head.slice(found.used);
  // "margherita e capricciosa": a second dish right after the name.
  for (let j = 0; j < rest.length; j++) {
    if (rest[j] !== "e" && rest[j] !== "ed") continue;
    const second = findProduct(rest.slice(j + 1), pool);
    if (second && second.score >= SURE)
      return {
        found,
        said,
        rest: rest.slice(0, j),
        mods: [],
        next: { words: [...rest.slice(j + 1), ...ws.slice(h)], by: "e" },
      };
  }
  const mods: Item["mods"] = [];
  let next: Item["next"] = null;
  let sign: Sign | null = null;
  let current: string[] = [];
  const flush = () => {
    if (sign && current.length) mods.push({ sign, words: current });
    current = [];
  };
  for (let i = h; i < ws.length; i++) {
    const w = ws[i]!;
    const s = signOf(w);
    if (s) {
      flush();
      sign = s;
    } else if (w === "/" || w === "&") {
      flush();
      next = { words: ws.slice(i + 1), by: "slash" };
      break;
    } else if (w === "," || w === "e" || w === "ed") {
      flush();
    } else if (sign) {
      current.push(w);
    } else {
      rest = [...rest, w];
    }
  }
  flush();
  return { found, said, rest, mods, next };
}

/**
 * What goes on top: a choice of the dish, a topping, an option, an ingredient doubled, or written
 * new. "3 wurstel interi": three, the würstel's price, called as written.
 */
function extraFor(
  typed: string[],
  product: Product,
  m: Menu,
): { extra: DraftExtra; choice: boolean; doubts: string[] } {
  const { count, rest: ws } = countOf(typed);
  const quantity = Math.min(5, count);
  const pizza = m.pizzaIds.has(product.id);
  // On a drink the lemon or the ice is free; on a dish an addition is € 1.
  const free = m.drinkIds.has(product.id);
  const own = product.options.flatMap((g) =>
    g.options.map((o) => ({ name: o.name, priceCents: o.priceCents, choice: g.minSelect > 0 })),
  );
  const candidates = [
    ...own,
    ...(pizza
      ? m.toppings.map((t) => ({
          name: t.name,
          priceCents: t.priceCents ?? DEFAULT_EXTRA_CENTS,
          choice: false,
        }))
      : []),
    ...product.ingredients.map((name) => ({
      name,
      priceCents: free ? 0 : DEFAULT_EXTRA_CENTS,
      choice: false,
    })),
  ];
  // The dish's own options first, at their price (the schiacciata's ripieni: Salsiccia € 2), then
  // the toppings every pizza has; then a name said with more words around it.
  const sure = (list: typeof own) => {
    const best = bestOf(ws, list, (c) => c.name);
    return best && best.score >= SURE ? best : null;
  };
  const best =
    sure(own) ??
    sure(candidates) ??
    wholeIn(ws, own, (c) => c.name) ??
    wholeIn(ws, candidates, (c) => c.name);
  const many = (name: string) => (count > 5 ? [`+ ${name}: al massimo 5`] : []);
  if (best) {
    const { priceCents, choice } = best.item;
    // A choice keeps its name: it is one of the dish's.
    const name = choice ? best.item.name : phrase(ws, best.item.name, m).slice(0, 40);
    return {
      extra: { name, priceCents, quantity: choice ? 1 : quantity },
      choice,
      doubts: [...(best.tie ? [`+ ${name}: o forse ${best.tie.name}?`] : []), ...many(name)],
    };
  }
  const name = capitalize(asTyped(ws, m).join(" ")).slice(0, 40);
  return {
    extra: { name, priceCents: free ? 0 : DEFAULT_EXTRA_CENTS, quantity },
    choice: false,
    doubts: [`+ ${name}: aggiunta nuova, ${free ? "gratis" : "a € 1,00"}`, ...many(name)],
  };
}

/** What is left out: one of its ingredients ("mozzarella in metà pizza": said so), or as written. */
function removedFor(ws: string[], products: Product[], m: Menu): string {
  const ingredients = products.flatMap((p) => p.ingredients);
  const best = bestOf(ws, ingredients, (i) => i);
  const found =
    (best && best.score >= SURE ? best : null) ??
    wholeIn(ws, ingredients, (i) => i) ??
    (best && best.score >= MAYBE ? best : null);
  return found ? phrase(ws, found.item, m).slice(0, 40) : capitalize(asTyped(ws, m).join(" ")).slice(0, 40);
}

/* ------------------------------------------------------------------ one line */

/**
 * "1 senza pomodoro", "una con patatine", "di cui 1 senza pomodoro": how many of the dish before
 * are different, and how (the words from the sign on). Null when the words are a dish of their own.
 */
function splitOf(ws: string[]): { count: number; mods: string[] } | null {
  const at = ws[0] === "di" && ws[1] === "cui" ? 2 : 0;
  const count = ws[at];
  const sign = ws[at + 1];
  if (count === undefined || sign === undefined || ws.length < at + 3 || !signOf(sign)) return null;
  if (ONE.has(count)) return { count: 1, mods: ws.slice(at + 1) };
  return /^\d{1,2}$/.test(count) ? { count: Number(count), mods: ws.slice(at + 1) } : null;
}

/** What "+ patatine", "senza cipolla" change on a dish already read: read on that dish alone. */
function changesOn(line: QuickDraftLine, mods: string[], m: Menu): QuickLine | null {
  const product = line.productId ? m.byId.get(line.productId) : undefined;
  if (!product) return null;
  const read = parseEntry([...words(product.name.replace(/\([^)]*\)/g, " ")), ...mods], "", {
    ...m,
    products: [{ product, names: namesOf(product.name) }],
  })[0];
  if (!read?.line) return null;
  return { ...read, doubts: read.doubts.filter((d) => !d.startsWith("Formato")) };
}

/** A dish with more changes on it: an addition said twice counts twice. */
function withChanges(line: QuickDraftLine, read: QuickDraftLine): QuickDraftLine {
  const extras = line.extras.map((e) => ({ ...e }));
  for (const e of read.extras) {
    const same = extras.find((x) => x.name.toLowerCase() === e.name.toLowerCase());
    if (same) same.quantity = Math.min(5, same.quantity + e.quantity);
    else extras.push({ ...e });
  }
  return {
    ...line,
    extras: extras.slice(0, 15),
    removed: [...new Set([...line.removed, ...read.removed])].slice(0, 15),
    notes: [line.notes, read.notes].filter(Boolean).join(", ").slice(0, 140),
  };
}

function entries(ws: string[], m: Menu): string[][] {
  const out: string[][] = [];
  let current: string[] = [];
  let mods = false;
  const startsDish = (i: number) => {
    const w = ws[i];
    return w !== undefined && (/^\d{1,2}x?$/.test(w) || /^x\d{1,2}$/.test(w) || ONE.has(w));
  };
  /** After a comma among the additions: a dish of its own, not one more addition ("…con funghi, coca"). */
  const newDish = (from: number) => {
    let to = ws.findIndex((w, i) => i >= from && (w === "," || !!signOf(w)));
    if (to < 0) to = ws.length;
    const phrase = ws.slice(from, to);
    const dish = findProduct(phrase, m.products);
    if (!dish || dish.score < SURE) return false;
    const onTop = Math.max(0, ...m.onTop.map((n) => score(content(phrase), n)));
    return dish.score > onTop;
  };
  for (let i = 0; i < ws.length; i++) {
    const w = ws[i]!;
    // "2 capricciose (1 senza pomodoro)", "… di cui una con patatine": some of them, changed.
    if (current.length > 0 && w === "di" && ws[i + 1] === "cui" && splitOf(ws.slice(i + 2))) {
      out.push(current);
      current = [];
      mods = false;
      i++;
      continue;
    }
    if (current.length > 0 && splitOf(ws.slice(i))) {
      out.push(current);
      current = [];
      mods = false;
    }
    // Among the additions "e 2 wurstel" is two more würstel, "e 2 coca" two cokes.
    const split =
      current.length > 0 &&
      (((w === "," || w === "e" || w === "ed") && startsDish(i + 1) && (!mods || newDish(i + 2))) ||
        (w === "," && (!mods || newDish(i + 1))));
    if (split) {
      out.push(current);
      current = [];
      mods = false;
      continue;
    }
    if (signOf(w) && current.length) mods = true;
    current.push(w);
  }
  if (current.length) out.push(current);
  return out;
}

function parseEntry(tokens: string[], text: string, m: Menu): QuickLine[] {
  let family = false;
  let starter = false;
  let ws: string[] = [];
  for (const w of tokens) {
    if (isFamily(w)) family = true;
    else if (isStarter(w)) {
      starter = true;
      if (["come", "x", "per", "da"].includes(ws.at(-1) ?? "")) ws.pop();
      // "Pizza intera" is not half and half; "+ 3 wurstel interi" says how they go on.
    } else if (!isIgnored(w) || ws.some((x) => signOf(x))) ws.push(w);
  }

  // How many: "2 …", "due …", "una …", "… x2"; "+ 3x wurstel" is how many würstel.
  let quantity = 1;
  const counted = (i: number) =>
    i > 0 &&
    (!!signOf(ws[i - 1]!) ||
      (["e", "ed", ","].includes(ws[i - 1]!) && ws.slice(0, i).some((x) => signOf(x))));
  const times = ws.findIndex((w, i) => /^(x\d{1,2}|\d{1,2}x)$/.test(w) && !counted(i));
  const spaced = ws.findIndex((w, i) => w === "x" && /^\d{1,2}$/.test(ws[i + 1] ?? "") && !counted(i));
  if (times >= 0) {
    quantity = Number(ws[times]!.replace("x", ""));
    ws.splice(times, 1);
  } else if (spaced >= 0) {
    quantity = Number(ws[spaced + 1]);
    ws.splice(spaced, 2);
  } else if (ws.length > 1 && ONE.has(ws[0]!)) {
    ws = ws.slice(1);
  } else if (ws.length > 1 && /^\d{1,2}$/.test(ws[0]!)) {
    // "4 formaggi" is a pizza, "4 margherita" are four.
    const head = (from: number) => {
      const rest = ws.slice(from);
      const h = rest.findIndex((w) => HALF.has(w) || w === "," || w === "/" || w === "&" || !!signOf(w));
      return findProduct(rest.slice(0, h < 0 ? rest.length : h), m.products);
    };
    const withNumber = head(0);
    const counted = head(1);
    if (!withNumber || !counted || counted.score >= withNumber.score - 0.1) {
      quantity = Number(ws[0]);
      ws = ws.slice(1);
    }
  }
  quantity = Math.min(MAX_QUANTITY, Math.max(1, quantity));

  const doubts: string[] = [];
  let a: Item | null;
  let b: Item | null = null;
  /** Additions written after the second pizza, with no "1/2": on the whole pizza. */
  let whole: Item["mods"] = [];
  const more: QuickLine[] = [];
  // "1/2 margherita con wurstel e 1/2 capricciosa"; but "- mozzarella in metà pizza" is half of
  // the mozzarella: after a "+" or a "-" it is half a pizza only when a pizza is named.
  const marks: number[] = [];
  let signed = false;
  ws.forEach((w, i) => {
    if (signOf(w)) signed = true;
    else if (HALF.has(w)) {
      const after = ws.slice(i + 1);
      const to = after.findIndex((x) => HALF.has(x) || x === "," || x === "/" || x === "&" || !!signOf(x));
      if (signed && !findProduct(after.slice(0, to < 0 ? after.length : to), m.pizzas)) return;
      marks.push(i);
      signed = false;
    }
  });
  if (marks.length) {
    // "1/2 margherita con wurstel e 1/2 capricciosa - carciofi"
    const parts = marks
      .map((at, n) => ws.slice(at + 1, marks[n + 1] ?? ws.length))
      .map((p) => {
        const s = [...p];
        while (s.length && ["e", "ed", "&", ","].includes(s.at(-1)!)) s.pop();
        while (s.length && ["e", "ed", "&", ","].includes(s[0]!)) s.shift();
        return s;
      })
      .filter((p) => p.length);
    a = parts[0] ? parseItem(parts[0], m.pizzas) : null;
    if (a?.next && parts.length === 1) {
      b = parseItem(a.next.words, m.pizzas);
      a = { ...a, next: null };
    } else b = parts[1] ? parseItem(parts[1], m.pizzas) : null;
    if (parts.length > 2) doubts.push("Più di due metà: ho preso le prime due");
    if (parts[1] && !b) doubts.push(`L'altra metà («${parts[1].join(" ")}») non l'ho trovata`);
  } else {
    a = parseItem(ws, m.products);
    if (a?.next) {
      const halves = family || a.next.by === "slash";
      const second = parseItem(a.next.words, halves ? m.pizzas : m.products);
      if (halves && second && m.pizzaIds.has(a.found.product.id)) {
        b = { ...second, mods: [] };
        whole = second.mods;
        if (second.next) more.push(...parseEntry(second.next.words, second.next.words.join(" "), m));
      } else more.push(...parseEntry(a.next.words, a.next.words.join(" "), m));
      a = { ...a, next: null };
    }
  }
  if (!a) return [{ text, line: null, doubts: ["Non l'ho trovato nel menu"] }, ...more];

  // "moretti grande": of the dishes as likely, the bigger one (the number in the name: 66cl).
  if (a.found.ties.length) {
    const big = a.rest.find((w) => ["grande", "grandi", "grossa", "grosse", "media", "medie"].includes(w));
    const small = a.rest.find((w) => ["piccola", "piccole", "piccolo", "piccoli"].includes(w));
    const size = (p: Product) => Number(/(\d+)\s*cl\b/i.exec(p.name)?.[1] ?? NaN);
    const sized = [a.found.product, ...a.found.ties].filter((p) => !Number.isNaN(size(p)));
    if ((big || small) && sized.length > 1) {
      const pick = sized.reduce((x, y) => ((big ? size(y) > size(x) : size(y) < size(x)) ? y : x));
      a = {
        ...a,
        found: { ...a.found, product: pick, tie: null, ties: [] },
        rest: a.rest.filter((w) => w !== (big ?? small)),
      };
    }
  }

  const product = a.found.product;
  if (!product.isAvailable) return [{ text, line: null, doubts: [`${product.name} è esaurito`] }, ...more];
  if (b && !b.found.product.isAvailable) doubts.push(`${b.found.product.name} è esaurita: tolta la metà`);
  if (b && (b.found.product.id === product.id || !b.found.product.isAvailable)) {
    a = { ...a, mods: [...a.mods, ...(b.found.product.isAvailable ? b.mods : [])] };
    b = null;
  }
  const pizza = m.pizzaIds.has(product.id);
  if (family && !pizza) {
    doubts.push(`${product.name} non è una pizza: niente familiare`);
    family = false;
  }
  for (const item of [a, b]) {
    if (!item) continue;
    const { found } = item;
    if (found.score < SURE) doubts.push(`Ho capito «${found.product.name}»: giusto?`);
    else if (found.tie) doubts.push(`${found.product.name}, o forse ${found.tie.name}?`);
  }

  const extras: DraftExtra[] = [];
  const removed: string[] = [];
  const notes: string[] = [];
  const two = !!b;
  const add = (extra: DraftExtra) => {
    const same = extras.find((e) => e.name.toLowerCase() === extra.name.toLowerCase());
    if (same) same.quantity = Math.min(5, same.quantity + extra.quantity);
    else extras.push({ ...extra });
  };
  /** Size, choice ("rossa"), "bianca", notes: the words after the name. */
  const readRest = (item: Item, half: string | null) => {
    let rest = item.rest.filter((w) => !STOP.has(w) && !FILLER.has(w));
    const p = item.found.product;
    for (const g of p.options.filter((g) => g.minSelect > 0)) {
      const o = g.options.find((o) => rest.some((w) => like(w, fold(o.name)) >= 0.8));
      if (!o) continue;
      add({ name: o.name, priceCents: o.priceCents, quantity: 1 });
      rest = rest.filter((w) => like(w, fold(o.name)) < 0.8);
    }
    const tomato = p.ingredients.find((i) => fold(i) === "pomodoro");
    if (tomato && rest.some((w) => w === "bianca" || w === "bianco")) {
      removed.push(half ? onHalfName(tomato, half) : tomato);
      rest = rest.filter((w) => w !== "bianca" && w !== "bianco");
    }
    if (rest.length) notes.push((half ? `metà ${half}: ` : "") + rest.join(" "));
  };
  const readMods = (item: Item | null, mods: Item["mods"], half: string | null) => {
    const on = item?.found.product ?? product;
    for (const mod of mods) {
      if (mod.sign === "+") {
        const r = extraFor(mod.words, on, m);
        add(r.choice || !half ? r.extra : { ...r.extra, name: onHalfName(r.extra.name, half) });
        doubts.push(...r.doubts);
      } else {
        const name = removedFor(mod.words, item ? [on] : [product, ...(b ? [b.found.product] : [])], m);
        removed.push(half ? onHalfName(name, half) : name);
      }
    }
  };

  // Size: "grande", "bombay", "baby"…; the first one when not said.
  let variantId: string | null = null;
  const variants = product.variants.filter((v) => v.isAvailable);
  if (product.variants.length) {
    const own = namesOf(product.name).flat();
    const said = content([...a.said, ...a.rest]).filter((w) => !own.some((n) => like(w, n) > 0));
    const best = said.length ? bestOf(said, variants, (v) => v.name) : null;
    const chosen = best && best.score >= 0.5 ? best.item : (variants[0] ?? null);
    if (!chosen)
      return [{ text, line: null, doubts: [`${product.name}: nessun formato disponibile`] }, ...more];
    variantId = chosen.id;
    if (best && best.score >= 0.5) {
      const taken = content(words(chosen.name));
      a = { ...a, rest: a.rest.filter((w) => !taken.some((t) => like(w, t) > 0)) };
    } else if (variants.length > 1)
      doubts.push(
        `Formato: ${chosen.name} (oppure ${variants
          .slice(1, 3)
          .map((v) => v.name)
          .join(", ")}…)`,
      );
  }

  readRest(a, two ? product.name : null);
  readMods(a, a.mods, two ? product.name : null);
  if (b) {
    readRest(b, b.found.product.name);
    readMods(b, b.mods, b.found.product.name);
  }
  readMods(null, whole, null);

  for (const p of [product, ...(b ? [b.found.product] : [])])
    for (const g of p.options.filter((g) => g.minSelect > 0)) {
      const names = new Set(g.options.map((o) => o.name.toLowerCase()));
      if (!extras.some((e) => names.has(e.name.toLowerCase())))
        doubts.push(`${p.name}: manca ${g.name.toLowerCase()} (lo scegli toccando la riga)`);
    }

  const line: QuickDraftLine = {
    productId: product.id,
    variantId,
    quantity,
    removed: [...new Set(removed)].slice(0, 15),
    extras: extras.slice(0, 15),
    notes: capitalize(notes.join(", ")).slice(0, 140),
    half: b?.found.product.id ?? null,
    ...(starter && pizza ? { asStarter: true } : {}),
    ...(family ? { family: true } : {}),
  };
  return [{ text, line, doubts }, ...more];
}

/* ------------------------------------------------------------------ the message */

const TIME = /(?:^|\s)(?:alle|ore|per le|h)?\s*(\d{1,2})(?:[:.,](\d{2}))?\s*$/i;

export function parseQuick(text: string, menu: StaffMenuDTO): QuickOrder {
  const m = menuOf(menu);
  const order: QuickOrder = { lines: [], table: null, covers: null, takeaway: null, notes: [] };
  /** The latest dish read: a line starting with "+" or "senza" goes on it. */
  let last: QuickLine | null = null;
  /** The latest dish written as such: "(1 senza pomodoro)" takes one of it. */
  let dish: QuickLine | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/^\s*[•*·]\s*/, "").trim();
    if (!line) continue;
    const plain = fold(line).replace(/\s+/g, " ");

    const covers =
      /^(\d{1,2}) ?(?:coperti|coperto|persone|pers|cop)\b\.?$/.exec(plain) ??
      /^(?:coperti|coperto|persone)\s*:?\s*(\d{1,2})$/.exec(plain);
    if (covers) {
      order.covers = Number(covers[1]);
      continue;
    }
    const table = /^(?:tavolo|tav|tavola)\.?\s*(?:n\.?\s*)?([a-z0-9]{1,6})$/.exec(plain);
    if (table) {
      order.table = table[1]!;
      continue;
    }
    const note = /^(?:nota|note|nb|n\.b\.)\s*[:\-]?\s*(.+)$/i.exec(line);
    if (note) {
      order.notes.push(note[1]!.trim());
      continue;
    }
    const takeaway = /^(?:da\s+|per\s+l\s*'?\s*)?asporto\b[\s,:-]*(.*)$/i.exec(line);
    if (takeaway) {
      let who = takeaway[1]!.trim();
      let pickupTime = "";
      const time = TIME.exec(who);
      if (time && (time[2] || /alle|ore|h/i.test(time[0]))) {
        const hh = Number(time[1]);
        const mm = Number(time[2] ?? "0");
        if (hh < 24 && mm < 60) {
          pickupTime = `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
          who = who.slice(0, time.index).trim();
        }
      }
      who = who
        .replace(/^(?:per|di|nome|a nome( di)?)\s+/i, "")
        .replace(/[,:-]+$/, "")
        .trim();
      order.takeaway = { name: who.replace(/\b\p{L}/gu, (c) => c.toUpperCase()).slice(0, 80), pickupTime };
      continue;
    }

    const ws = words(line);
    const ml: Menu = { ...m, spelled: spellingOf(line) };
    // "+ patatine", "senza cipolla" on a line of their own: on the dish before.
    if (last?.line && ws.length > 1 && signOf(ws[0]!)) {
      const read = changesOn(last.line, ws, ml);
      if (read?.line) {
        last.line = withChanges(last.line, read.line);
        last.doubts.push(...read.doubts);
        last.text += `\n${line}`;
        continue;
      }
    }

    const parts = entries(ws, ml);
    for (const part of parts) {
      const text = parts.length > 1 ? part.join(" ") : line;
      // "2 capricciose (1 senza pomodoro)": one capricciosa, and one without tomato.
      const split = splitOf(part);
      const read = split && dish?.line ? changesOn(dish.line, split.mods, ml) : null;
      if (split && dish?.line && read?.line) {
        if (split.count >= dish.line.quantity) {
          // "1 capricciosa (1 senza pomodoro)": that same one.
          dish.line = withChanges(dish.line, read.line);
          dish.doubts.push(...read.doubts);
          dish.text += ` (${text})`;
          last = dish;
        } else {
          // Right after it: nothing else is read in between.
          dish.line = { ...dish.line, quantity: dish.line.quantity - split.count };
          last = {
            text,
            line: { ...withChanges(dish.line, read.line), quantity: split.count },
            doubts: read.doubts,
          };
          order.lines.push(last);
        }
        continue;
      }
      const lines = parseEntry(part, text, ml);
      order.lines.push(...lines);
      last = lines.at(-1) ?? last;
      dish = last;
    }
  }
  return order;
}
