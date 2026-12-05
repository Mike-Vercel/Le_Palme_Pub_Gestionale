import { ESC_T, encodeText } from "./codepages";
import { layout, type TicketDocument, type TextSize } from "./document";
import type { CodePage } from "./models";

/**
 * ESC/POS driver (Epson's command language, also spoken by most thermal printers).
 * Only widely supported commands are used: initialize, character table, alignment, emphasis,
 * character size, reverse printing, feed and cut.
 */

const ESC = 0x1b;
const FS = 0x1c;
const GS = 0x1d;
const LF = 0x0a;

export interface EscPosOptions {
  columns: number;
  codePage: CodePage;
  cutter: boolean;
  invert: boolean;
  bigText: boolean;
}

const SIZE_BYTE: Record<TextSize, number> = { normal: 0x00, tall: 0x01, big: 0x11 };
const ALIGN_BYTE = { left: 0, center: 1, right: 2 } as const;

function render(doc: TicketDocument, options: EscPosOptions): number[] {
  const out: number[] = [
    ESC,
    0x40, // ESC @: initialize (clears styles left by other programs)
    // FS .: out of Chinese/Kanji mode. Compatible printers often start in it, and then skip the
    // accented letters ("già" came out "gi"); printers without that mode ignore it.
    FS,
    0x2e,
    ESC,
    0x74,
    ESC_T[options.codePage], // ESC t n: character table
    ESC,
    0x4d,
    0x00, // ESC M 0: font A
    ESC,
    0x32, // ESC 2: default line spacing
  ];
  let align = -1;
  let bold = false;
  let size = 0;
  let invert = false;
  const set = (a: number, b: boolean, s: number, i: boolean) => {
    if (a !== align) out.push(ESC, 0x61, (align = a));
    if (b !== bold) out.push(ESC, 0x45, (bold = b) ? 1 : 0);
    if (s !== size) out.push(GS, 0x21, (size = s));
    if (i !== invert) out.push(GS, 0x42, (invert = i) ? 1 : 0);
  };

  for (const item of layout(doc, options)) {
    if (item.kind === "line") {
      const inverted = options.invert && item.invert;
      set(ALIGN_BYTE[item.align], item.bold, options.bigText ? SIZE_BYTE[item.size] : 0, inverted);
      // Inverted text gets a space on each side so the black band does not touch the letters.
      const text = inverted ? ` ${item.text} ` : item.text;
      out.push(...encodeText(text.trimEnd() || (inverted ? " " : ""), options.codePage), LF);
    } else if (item.kind === "feed") {
      set(0, false, 0, false);
      out.push(ESC, 0x64, item.lines); // ESC d n: print and feed n lines
    } else {
      set(0, false, 0, false);
      if (options.cutter)
        out.push(GS, 0x56, 0x42, 0x00); // GS V 66 0: feed to the cutter, partial cut
      else out.push(ESC, 0x64, 0x06); // no cutter: leave room to tear the paper
    }
  }
  set(0, false, 0, false);
  return out;
}

/** Printer bytes for a ticket, repeated for each copy (every copy ends with its own cut). */
export function renderEscPos(doc: TicketDocument, options: EscPosOptions, copies = 1): Uint8Array {
  const hasCut = doc.blocks.some((b) => b.kind === "cut");
  const one = render(hasCut ? doc : { blocks: [...doc.blocks, { kind: "cut" }] }, options);
  const total = Math.max(1, Math.min(5, copies));
  const bytes = new Uint8Array(one.length * total);
  for (let i = 0; i < total; i++) bytes.set(one, i * one.length);
  return bytes;
}

/**
 * ESC/POS real-time status requests (DLE EOT n), answered even while the printer is offline.
 * Exposed for documentation and tests; the local print service sends them itself.
 */
export const DLE_EOT = {
  printer: [0x10, 0x04, 0x01],
  offlineCause: [0x10, 0x04, 0x02],
  errorCause: [0x10, 0x04, 0x03],
  paper: [0x10, 0x04, 0x04],
} as const;
