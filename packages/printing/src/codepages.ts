import type { CodePage } from "./models";

/**
 * Thermal printers print single-byte character tables, not Unicode. Text is first reduced to the
 * characters the chosen table has (so the layout counts real printed columns), then encoded.
 */

// Code page 850, bytes 0x80–0xFF (one row = 16 bytes).
const CP850_HIGH = [
  "ÇüéâäàåçêëèïîìÄÅ",
  "ÉæÆôöòûùÿÖÜø£Ø×ƒ",
  "áíóúñÑªº¿®¬½¼¡«»",
  "░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐",
  "└┴┬├─┼ãÃ╚╔╩╦╠═╬¤",
  "ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀",
  "ÓßÔÒõÕµþÞÚÛÙýÝ¯´",
  "­±‗¾¶§÷¸°¨·¹³²■ ",
].join("");

// Code page 858 = 850 with the euro sign in place of the dotless i (0xD5).
const CP858_HIGH = CP850_HIGH.slice(0, 0x55) + "€" + CP850_HIGH.slice(0x56);

// Windows-1252, bytes 0x80–0x9F (undefined positions are empty); 0xA0–0xFF match Unicode.
const WPC1252_80 = "€\u0000‚ƒ„…†‡ˆ‰Š‹Œ\u0000Ž\u0000\u0000‘’“”•–—˜™š›œ\u0000žŸ";

function tableOf(high: string): Map<string, number> {
  const map = new Map<string, number>();
  [...high].forEach((ch, i) => {
    if (ch !== "\u0000") map.set(ch, 0x80 + i);
  });
  return map;
}

const TABLES: Record<CodePage, Map<string, number>> = {
  cp850: tableOf(CP850_HIGH),
  cp858: tableOf(CP858_HIGH),
  wpc1252: (() => {
    const map = tableOf(WPC1252_80);
    for (let c = 0xa0; c <= 0xff; c++) map.set(String.fromCharCode(c), c);
    return map;
  })(),
  ascii: new Map(),
};

/** ESC t n values (Epson numbering, used by most ESC/POS printers). */
export const ESC_T: Record<CodePage, number> = { cp850: 2, cp858: 19, wpc1252: 16, ascii: 0 };

/** Typographic characters with a plain replacement. */
const FALLBACK: Record<string, string> = {
  "‘": "'",
  "’": "'",
  "‚": "'",
  "‛": "'",
  "′": "'",
  "“": '"',
  "”": '"',
  "„": '"',
  "«": '"',
  "»": '"',
  "–": "-",
  "—": "-",
  "−": "-",
  "‐": "-",
  "‑": "-",
  "…": "...",
  "•": "*",
  "·": "-",
  "×": "x",
  "€": "EUR",
  " ": " ",
  "­": "",
  " ": " ",
  " ": " ",
  "°": "o",
  º: "o",
  ª: "a",
  ß: "ss",
  æ: "ae",
  Æ: "AE",
  œ: "oe",
  Œ: "OE",
  ø: "o",
  Ø: "O",
};

/** à è é ì ò ù (and capitals), decomposed: an accent Italian writes as an apostrophe when it cannot print it. */
const GRAVE_OR_ACUTE = /^[aeiouAEIOU][̀́]$/u;

const PICTOGRAPH = /\p{Extended_Pictographic}|\p{Variation_Selector}|‍/u;
const WIDE_SCRIPT = /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}/u;

/**
 * Text made only of characters the code page can print, one character = one printed column.
 * Accents survive where the table has them ("Perché" stays); otherwise an Italian accent becomes an
 * apostrophe ("Perche'", "gia'") and other marks are dropped ("Señor" → "Senor").
 */
export function toPrintable(text: string, codePage: CodePage): string {
  const table = TABLES[codePage];
  let out = "";
  for (const ch of text.normalize("NFC")) {
    const code = ch.codePointAt(0)!;
    if (code >= 0x20 && code < 0x7f) {
      out += ch;
    } else if (ch === "\n" || ch === "\r" || ch === "\t") {
      out += " ";
    } else if (table.has(ch) && ch !== "­" && ch !== " ") {
      out += ch;
    } else if (PICTOGRAPH.test(ch) || WIDE_SCRIPT.test(ch) || code < 0x20 || (code >= 0x7f && code < 0xa0)) {
      // Emoji, Chinese names and control characters: not printable on a Latin table.
      continue;
    } else if (FALLBACK[ch] !== undefined) {
      const sub = FALLBACK[ch]!;
      out += [...sub].every((c) => c.charCodeAt(0) < 0x7f || table.has(c)) ? sub : "?";
    } else if (GRAVE_OR_ACUTE.test(ch.normalize("NFD"))) {
      // Without accents, as Italian is typed on a keyboard without them: "già" → "gia'".
      out += `${ch.normalize("NFD")[0]}'`;
    } else {
      const base = ch.normalize("NFD").replace(/\p{Mark}/gu, "");
      out += base && [...base].every((c) => c.charCodeAt(0) < 0x7f) ? base : "?";
    }
  }
  return out.replace(/ {2,}/g, " ");
}

/** Bytes for text already reduced with toPrintable (unknown characters become "?"). */
export function encodeText(text: string, codePage: CodePage): number[] {
  const table = TABLES[codePage];
  const bytes: number[] = [];
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code >= 0x20 && code < 0x7f) bytes.push(code);
    else bytes.push(table.get(ch) ?? 0x3f);
  }
  return bytes;
}

/** For tests: the full 0x80–0xFF row of a table. */
export function highTable(codePage: Exclude<CodePage, "ascii" | "wpc1252">): string {
  return codePage === "cp858" ? CP858_HIGH : CP850_HIGH;
}
