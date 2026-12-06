import { toPrintable } from "./codepages";
import type { CodePage } from "./models";

/**
 * A ticket as a printer-independent document. Drivers (ESC/POS today) turn it into the printer's
 * language; the text renderer shows the same layout as a preview.
 */

export type TextSize =
  /** Normal font. */
  | "normal"
  /** Double height: same characters per line, more visible. */
  | "tall"
  /** Double width and height: half the characters per line. */
  | "big";

export type Align = "left" | "center" | "right";

/**
 * A space the line never breaks at ("1/2 Capricciosa", "- OLIVE"): it prints as a space, but the
 * words it joins stay on one line.
 */
export const GLUE = "\u00a0";

/** Text reduced to the code page, the glue kept (toPrintable would turn it into a plain space). */
function printable(text: string, codePage: CodePage): string {
  return text
    .split(GLUE)
    .map((part) => toPrintable(part, codePage))
    .join(GLUE);
}

/** The glue printed as the space it is. */
const unglue = (line: string) => line.split(GLUE).join(" ");

export interface RowCell {
  text: string;
  /** Columns the cell takes (longer text pushes the rest of the row to the right). */
  width: number;
  align?: "left" | "right";
}

export type Block =
  | {
      kind: "text";
      text: string;
      align?: Align;
      bold?: boolean;
      size?: TextSize;
      /** White on black. */
      invert?: boolean;
      /** Every line starts this many columns in. */
      indent?: number;
      /** Continuation lines start this many further columns in (lists, quantities). */
      hang?: number;
    }
  /** Text on the left, value on the right (prices, totals). */
  | { kind: "pair"; left: string; right: string; bold?: boolean; size?: TextSize; indent?: number }
  /**
   * Table row, like a till receipt: fixed-width cells (quantity, price), then text that wraps
   * within its own column, and a value on the right of the first line.
   */
  | {
      kind: "row";
      cells: RowCell[];
      /** The text, or several entries one under the other ("1/2 Margherita", "1/2 Capricciosa"). */
      text: string | string[];
      /**
       * Words before the entries ("FAMILIARE ->"): beside them when each fits on its line, alone on
       * the first line with the entries under it otherwise.
       */
      lead?: string;
      /** Continuation lines of an entry start this many further columns in. */
      hang?: number;
      /**
       * The entries on one line when they all fit ("Capricciosa (+ Wurstel) (- OLIVE)"), otherwise
       * each from the start of a line.
       */
      together?: boolean;
      right?: string;
      bold?: boolean;
      size?: TextSize;
    }
  | { kind: "rule"; char?: "-" | "=" }
  | { kind: "feed"; lines?: number }
  | { kind: "cut" };

export interface TicketDocument {
  blocks: Block[];
}

export interface LaidLine {
  kind: "line";
  text: string;
  align: Align;
  bold: boolean;
  size: TextSize;
  invert: boolean;
}

export type LaidOut = LaidLine | { kind: "feed"; lines: number } | { kind: "cut" };

export interface LayoutOptions {
  columns: number;
  codePage: CodePage;
  /** The printer can print double width/height text. */
  bigText?: boolean;
}

function widthFor(size: TextSize, columns: number): number {
  return size === "big" ? Math.floor(columns / 2) : columns;
}

/** Word wrap; words longer than a line are split. Continuation lines get `hang` leading spaces. */
export function wrap(text: string, width: number, hang = 0): string[] {
  // Split at plain spaces only: the glue keeps its words together.
  const words = text
    .trim()
    .split(/[ \t\n\r]+/)
    .filter(Boolean);
  if (words.length === 0) return [""];
  const indent = " ".repeat(Math.min(hang, Math.max(0, width - 8)));
  const lines: string[] = [];
  let current = "";
  const room = () => width - (lines.length > 0 ? indent.length : 0);
  const push = () => {
    lines.push((lines.length > 0 ? indent : "") + current);
    current = "";
  };
  for (let word of words) {
    while (word.length > 0) {
      const space = current ? 1 : 0;
      if (current.length + space + word.length <= room()) {
        current += (space ? " " : "") + word;
        word = "";
      } else if (!current && word.length > room()) {
        current = word.slice(0, room());
        word = word.slice(room());
        push();
      } else {
        push();
      }
    }
  }
  if (current) push();
  return lines;
}

/** Lines exactly as they will be printed, for a given paper width and character table. */
export function layout(doc: TicketDocument, options: LayoutOptions): LaidOut[] {
  const { columns, codePage } = options;
  const out: LaidOut[] = [];
  const sized = (s: TextSize | undefined): TextSize =>
    options.bigText === false ? "normal" : (s ?? "normal");

  for (const block of doc.blocks) {
    switch (block.kind) {
      case "text": {
        const size = sized(block.size);
        const width = widthFor(size, columns);
        const indent = Math.max(0, Math.min(block.indent ?? 0, width - 12));
        for (const text of wrap(printable(block.text, codePage), width - indent, block.hang ?? 0)) {
          out.push({
            kind: "line",
            text: " ".repeat(indent) + unglue(text),
            align: block.align ?? "left",
            bold: !!block.bold,
            size,
            invert: !!block.invert,
          });
        }
        break;
      }
      case "pair": {
        const size = sized(block.size);
        const width = widthFor(size, columns);
        const right = toPrintable(block.right, codePage).trim();
        const indent = " ".repeat(Math.max(0, Math.min(block.indent ?? 0, width - 20)));
        const leftWidth = Math.max(8, width - right.length - 1 - indent.length);
        const left = wrap(toPrintable(block.left, codePage), leftWidth, 2).map((l) => indent + l);
        left.forEach((l, i) => {
          const last = i === left.length - 1;
          const text = last ? l + " ".repeat(Math.max(1, width - l.length - right.length)) + right : l;
          out.push({ kind: "line", text, align: "left", bold: !!block.bold, size, invert: false });
        });
        break;
      }
      case "row": {
        const size = sized(block.size);
        const width = widthFor(size, columns);
        const prefix = block.cells
          .map((c) => {
            const text = toPrintable(c.text, codePage).trim();
            return c.align === "right" ? text.padStart(c.width) : text.padEnd(c.width);
          })
          .map((cell) => `${cell} `)
          .join("");
        const right = block.right ? toPrintable(block.right, codePage).trim() : "";
        const reserved = right ? right.length + 1 : 0;
        const room = width - prefix.length - reserved;
        const texts = (Array.isArray(block.text) ? block.text : [block.text]).map((t) =>
          printable(t, codePage),
        );
        const lead = block.lead ? printable(block.lead, codePage).trim() : "";
        const hang = block.hang ?? 0;
        const entries = (w: number) => {
          const all = texts.map((t) => t.trim()).join(" ");
          return (block.together && all.length <= w ? [all] : texts).flatMap((t) => wrap(t, w, hang));
        };
        const withRight = (l: string) =>
          right ? l + " ".repeat(Math.max(1, width - l.length - right.length)) + right : l;
        let lines: string[];
        if (room >= 10) {
          // "FAMILIARE -> 1/2 Margherita" with "1/2 Napoli" under the first half, when both fit.
          const besideRoom = room - lead.length - 1;
          const beside = !!lead && besideRoom >= 12 && texts.every((t) => t.trim().length <= besideRoom);
          const column = prefix.length + (beside ? lead.length + 1 : 0);
          const body = entries(beside ? besideRoom : room);
          const first = beside ? `${lead} ${body.shift()}` : lead || body.shift()!;
          lines = [withRight(prefix + first), ...body.map((l) => " ".repeat(column) + l)];
        } else {
          // Narrow paper or big text: cells and value on the first line, the text below at full width.
          const head = prefix.trimEnd();
          lines = [
            ...(head.length + reserved <= width
              ? [withRight(head)]
              : [head, ...(right ? [withRight("")] : [])]),
            ...[...(lead ? [lead] : []), ...entries(width - 2)].map((l) => `  ${l}`),
          ];
        }
        for (const l of lines)
          out.push({ kind: "line", text: unglue(l), align: "left", bold: !!block.bold, size, invert: false });
        break;
      }
      case "rule":
        out.push({
          kind: "line",
          text: (block.char ?? "-").repeat(columns),
          align: "left",
          bold: false,
          size: "normal",
          invert: false,
        });
        break;
      case "feed":
        out.push({ kind: "feed", lines: Math.max(1, Math.min(10, block.lines ?? 1)) });
        break;
      case "cut":
        out.push({ kind: "cut" });
        break;
    }
  }
  return out;
}

/** Plain-text preview of the printed ticket (big text shown in capitals, one cell per character). */
export function renderText(doc: TicketDocument, options: LayoutOptions): string {
  const { columns } = options;
  const rows: string[] = [];
  for (const item of layout(doc, options)) {
    if (item.kind === "feed") {
      for (let i = 0; i < item.lines; i++) rows.push("");
      continue;
    }
    if (item.kind === "cut") {
      rows.push("✂" + "┈".repeat(columns - 1));
      continue;
    }
    const text = item.size === "big" ? [...item.text].join(" ").trimEnd() : item.text;
    const pad = Math.max(0, columns - text.length);
    const left = item.align === "center" ? Math.floor(pad / 2) : item.align === "right" ? pad : 0;
    rows.push((" ".repeat(left) + text).trimEnd());
  }
  return rows.join("\n");
}
