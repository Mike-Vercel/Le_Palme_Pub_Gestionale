import { describe, expect, it } from "vitest";
import {
  cancellationTicket,
  columnsFor,
  encodeText,
  layout,
  orderTicket,
  printerModel,
  renderEscPos,
  renderFpMate,
  renderText,
  testTicket,
  toPrintable,
  wrap,
  type TicketOrder,
} from "../src";
import { highTable } from "../src/codepages";

const order: TicketOrder = {
  number: "A-1042",
  fulfillment: "DELIVERY",
  placedAt: new Date("2026-12-01T18:42:00Z"),
  confirmedAt: new Date("2026-12-01T18:43:00Z"),
  readyBy: new Date("2026-12-01T19:05:00Z"),
  scheduledFor: null,
  customerName: "Mario Rossi",
  customerPhone: "+39 333 123 4567",
  address: "Via Roma 1, 00100 Roma RM",
  addressDetails: "Scala B · Piano 2 · Citofono: Rossi",
  riderNotes: "Suonare due volte",
  kitchenNotes: "Allergia alle arachidi!",
  items: [
    {
      quantity: 2,
      name: "Ravioli di gamberi al vapore con erba cipollina",
      code: "D12",
      variant: "6 pezzi",
      modifiers: [{ name: "Salsa piccante", quantity: 1, unitPriceCents: 50 }],
      notes: "senza cipolla",
      unitPriceCents: 700,
      lineTotalCents: 1400,
      categoryId: "cat-food",
    },
    {
      quantity: 1,
      name: "Birra Tsingtao 🍺",
      code: null,
      variant: null,
      modifiers: [],
      notes: null,
      unitPriceCents: 450,
      lineTotalCents: 450,
      categoryId: "cat-drinks",
    },
  ],
  paymentMethod: "CASH_ON_DELIVERY",
  toCollectCents: 2350,
  subtotalCents: 1850,
  discountCents: 0,
  couponCode: null,
  deliveryFeeCents: 300,
  serviceFeeCents: 0,
  tipCents: 200,
  totalCents: 2350,
};

const ctx = {
  restaurantName: "Le Palme Pub",
  station: "Cucina",
  showPrices: false,
  categoryIds: null,
  timeZone: "Europe/Rome",
  printedAt: new Date("2026-12-01T18:43:05Z"),
};

const t20 = printerModel("epson-tm-t20iii");
const opts = { columns: 48, codePage: "cp858" as const, bigText: true };

describe("code pages", () => {
  it("has full 128-character tables", () => {
    expect([...highTable("cp850")]).toHaveLength(128);
    expect([...highTable("cp858")]).toHaveLength(128);
  });

  it("keeps Italian accents and the euro sign on PC858", () => {
    expect(toPrintable("Perché più € — “ciao”…", "cp858")).toBe('Perché più € - "ciao"...');
    expect(encodeText("àèéìòù€", "cp858")).toEqual([0x85, 0x8a, 0x82, 0x8d, 0x95, 0x97, 0xd5]);
  });

  it("falls back to plain letters where the table has no accents", () => {
    expect(toPrintable("Perché più 12,00 €", "ascii")).toBe("Perche piu 12,00 EUR");
    expect(toPrintable("Prezzo € 5", "cp850")).toBe("Prezzo EUR 5");
    expect(encodeText("€", "wpc1252")).toEqual([0x80]);
  });

  it("drops emoji and Chinese characters", () => {
    expect(toPrintable("Bao 包子 🔥 piccante", "cp858")).toBe("Bao piccante");
  });
});

describe("layout", () => {
  it("wraps words and indents continuation lines", () => {
    expect(wrap("2 x Ravioli di gamberi al vapore", 16, 4)).toEqual([
      "2 x Ravioli di",
      "    gamberi al",
      "    vapore",
    ]);
    expect(wrap("Supercalifragilistichespiralidoso", 10)).toEqual([
      "Supercalif",
      "ragilistic",
      "hespiralid",
      "oso",
    ]);
  });

  it("lays out table rows like a till receipt", () => {
    const row = {
      kind: "row" as const,
      cells: [
        { text: "2x", width: 3 },
        { text: "8,50", width: 6, align: "right" as const },
      ],
      text: "NS36 - Noodles saltati con manzo",
      right: "17,00",
    };
    expect(renderText({ blocks: [row] }, { ...opts, columns: 32 })).toBe(
      ["2x    8,50 NS36 - Noodles  17,00", "           saltati con", "           manzo"].join("\n"),
    );
    // No room for a column (big text): quantity, price and total first, the name below.
    const big = layout({ blocks: [{ ...row, size: "big" as const }] }, { ...opts, columns: 32 });
    expect(big.map((l) => (l.kind === "line" ? l.text : ""))).toEqual([
      "2x    8,50 17,00",
      "  NS36 - Noodles",
      "  saltati con",
      "  manzo",
    ]);
  });

  it("never exceeds the paper width", () => {
    const doc = orderTicket(order, { ...ctx, showPrices: true })!;
    for (const cols of [32, 35, 48]) {
      for (const line of layout(doc, { ...opts, columns: cols })) {
        if (line.kind !== "line") continue;
        const width = line.size === "big" ? Math.floor(cols / 2) : cols;
        expect(line.text.length, line.text).toBeLessThanOrEqual(width);
      }
    }
  });

  it("knows the TM-T20III paper widths", () => {
    expect(columnsFor(t20, 80)).toBe(48);
    expect(columnsFor(t20, 58)).toBe(35);
    expect(columnsFor(t20, 80, 42)).toBe(42);
  });
});

describe("order ticket", () => {
  it("has everything the kitchen needs", () => {
    const text = renderText(orderTicket(order, ctx)!, opts);
    for (const part of [
      "CUCINA",
      "# A - 1 0 4 2",
      "C O N S E G N A",
      "Ricevuto 19:42 · accettato 19:43",
      "PRONTO ALLE 20:05",
      "Mario Rossi",
      "Tel. +39 333 123 4567",
      "Via Roma 1, 00100 Roma RM",
      "Scala B · Piano 2 · Citofono: Rossi",
      "Note per il rider: Suonare due volte",
      "Qtà Descrizione",
      "2x  D12 - Ravioli di gamberi al vapore con erba",
      "6 pezzi",
      "+ Salsa piccante",
      "! senza cipolla",
      "1x  Birra Tsingtao",
      "NOTE PER LA CUCINA",
      "Allergia alle arachidi!",
      "Articoli: 3",
      "DA INCASSARE ALLA CONSEGNA",
      "23,50 € - CONTANTI",
    ])
      expect(text).toContain(part);
    expect(text).not.toContain("TOTALE");
    expect(text).not.toContain("14,00");
  });

  it("adds prices and totals for the till copy", () => {
    const text = renderText(orderTicket(order, { ...ctx, station: "Cassa", showPrices: true })!, opts);
    // Like the till receipt: quantity, unit price, code and name, line total.
    expect(text).toMatch(/Qtà Prezzo Descrizione +Euro\n/);
    expect(text).toMatch(/2x {4}7,00 D12 - Ravioli di gamberi al +14,00\n {11}vapore con erba cipollina\n/);
    expect(text).toMatch(/1x {4}4,50 Birra Tsingtao +4,50\n/);
    expect(text).toContain("+ Salsa piccante (+0,50)");
    expect(text).toMatch(/Consegna\s+3,00 €/);
    expect(text).toMatch(/Mancia rider\s+2,00 €/);
    expect(text).toMatch(/TOTALE\s+23,50 €/);
    expect(text).toContain("Documento non fiscale");
  });

  it("prints only the station's categories", () => {
    const bar = renderText(
      orderTicket(order, { ...ctx, station: "Bar", categoryIds: ["cat-drinks"] })!,
      opts,
    );
    expect(bar).toContain("1x  Birra Tsingtao");
    expect(bar).not.toContain("Ravioli");
    expect(bar).toContain("+ 1 prodotto su altre postazioni");
    expect(orderTicket(order, { ...ctx, categoryIds: ["cat-desserts"] })).toBeNull();
  });

  it("marks reprints and scheduled orders", () => {
    const text = renderText(
      orderTicket(
        {
          ...order,
          scheduledFor: new Date("2026-12-02T19:30:00Z"),
          fulfillment: "PICKUP",
          toCollectCents: 1850,
        },
        { ...ctx, reprint: true },
      )!,
      opts,
    );
    expect(text).toContain("*** RISTAMPA ***");
    expect(text).toMatch(/PROGRAMMATO: RITIRO mer 02\/12 alle 20:30/);
    expect(text).toContain("DA INCASSARE AL RITIRO");
    expect(text).not.toContain("Via Roma");
  });

  it("says when the order was paid online", () => {
    const text = renderText(
      orderTicket({ ...order, paymentMethod: "ONLINE", toCollectCents: null }, ctx)!,
      opts,
    );
    expect(text).toContain("PAGATO ONLINE");
    expect(text).not.toContain("DA INCASSARE");
  });

  it("prints cancellations", () => {
    const text = renderText(cancellationTicket(order, ctx, "Cliente non raggiungibile"), opts);
    expect(text).toContain("O R D I N E   A N N U L L A T O");
    expect(text).toContain("Motivo: Cliente non raggiungibile");
  });
});

describe("phone numbers", () => {
  it("are easy to read on paper", async () => {
    const { formatPhone } = await import("../src");
    expect(formatPhone("+393331234567")).toBe("+39 333 123 4567");
    expect(formatPhone("3331234567")).toBe("333 123 4567");
    expect(formatPhone("+390912345678")).toBe("+39 0912345678");
    expect(formatPhone("+44 20 7946 0958")).toBe("+44 20 7946 0958");
  });
});

describe("ESC/POS", () => {
  const escpos = { columns: 48, codePage: "cp858" as const, ...t20.capabilities };

  it("initializes, selects PC858 and cuts", () => {
    const bytes = [...renderEscPos(orderTicket(order, ctx)!, escpos)];
    expect(bytes.slice(0, 5)).toEqual([0x1b, 0x40, 0x1b, 0x74, 19]);
    expect(bytes.slice(-4)).toEqual([0x1d, 0x56, 0x42, 0x00]);
    // Double width+height for the order number, reverse printing on.
    const hex = Buffer.from(bytes).toString("hex");
    expect(hex).toContain("1d2111");
    expect(hex).toContain("1d4201");
    expect(Buffer.from(bytes).toString("latin1")).toContain("Mario Rossi");
  });

  it("repeats copies, each with its cut", () => {
    const doc = testTicket({
      restaurantName: "Le Palme Pub",
      printerName: "Cucina",
      modelName: "Epson TM-T20III",
      connection: "192.168.1.50:9100",
      columns: 48,
      codePageLabel: "PC858",
      timeZone: "Europe/Rome",
      printedAt: new Date(),
    });
    const one = renderEscPos(doc, escpos, 1);
    const two = renderEscPos(doc, escpos, 2);
    expect(two.length).toBe(one.length * 2);
  });

  it("feeds instead of cutting on printers without a cutter", () => {
    const bytes = [...renderEscPos({ blocks: [{ kind: "text", text: "x" }] }, { ...escpos, cutter: false })];
    expect(bytes.slice(-3)).toEqual([0x1b, 0x64, 0x06]);
  });

  it("downgrades big text when the printer cannot print it", () => {
    const hex = Buffer.from(
      renderEscPos(
        { blocks: [{ kind: "text", text: "GRANDE", size: "big" }] },
        { ...escpos, bigText: false },
      ),
    ).toString("hex");
    expect(hex).not.toContain("1d2111");
  });
});

describe("Epson fiscal printers (fpmate)", () => {
  const fp = { columns: 42, codePage: "wpc1252" as const };

  it("prints the ticket as one non-fiscal document per copy", () => {
    const json = JSON.parse(renderFpMate(orderTicket(order, ctx)!, fp, 2)) as { documents: string[] };
    expect(json.documents).toHaveLength(2);
    const xml = json.documents[0]!;
    expect(xml).toContain("<printerNonFiscal>");
    expect(xml).toContain('<beginNonFiscal operator="1" />');
    expect(xml).toContain('<endNonFiscal operator="1" />');
    expect(xml).not.toMatch(/printerFiscalReceipt|beginFiscalReceipt/);
    // Order number: big → double height (bold) at full width, centred.
    expect(xml).toMatch(/font="4" data=" +#A-1042"/);
    expect(xml).toContain('data="Mario Rossi"');
    expect(xml).toContain("Allergia alle arachidi!");
  });

  it("keeps lines within the paper width and escapes XML", () => {
    const doc = { blocks: [{ kind: "text" as const, text: 'Note: "piccante" & <senza> aglio' }] };
    const xml = (JSON.parse(renderFpMate(doc, fp)) as { documents: string[] }).documents[0]!;
    expect(xml).toContain("&quot;piccante&quot; &amp; &lt;senza&gt;");
    for (const m of xml.matchAll(/data="([^"]*)"/g)) {
      const text = m[1]!.replace(/&(quot|amp|lt|gt|apos);/g, "_");
      expect(text.length).toBeLessThanOrEqual(42);
    }
  });

  it("is offered as a model with its own connection", () => {
    const m = printerModel("epson-fp-rt");
    expect(m.format).toBe("fpmate");
    expect(m.transports).toEqual(["fpmate"]);
  });
});
