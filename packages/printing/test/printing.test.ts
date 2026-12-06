import { describe, expect, it } from "vitest";
import {
  cancellationTicket,
  columnsFor,
  dayCloseTicket,
  encodeText,
  layout,
  mergeTicketOrders,
  orderTicket,
  printerModel,
  renderEscPos,
  renderFpMate,
  removedTicket,
  renderText,
  testTicket,
  ticketSections,
  toPrintable,
  wrap,
  type TicketDocument,
  type TicketItem,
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

/**
 * What the paper says: the preview (double-width text spelled out "M a r g h e r i t a") followed
 * by the same lines as plain text, so dishes printed large can be checked word by word.
 */
const paper = (doc: TicketDocument) =>
  `${renderText(doc, opts)}\n${layout(doc, opts)
    .flatMap((l) => (l.kind === "line" ? [l.text] : []))
    .join("\n")}`;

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
    // Italian accents as typed without them: "già" → "gia'", never "gi".
    expect(toPrintable("Perché più 12,00 €", "ascii")).toBe("Perche' piu' 12,00 EUR");
    expect(toPrintable("Già sono state pagate, è così", "ascii")).toBe("Gia' sono state pagate, e' cosi'");
    expect(toPrintable("Señor Müller", "ascii")).toBe("Senor Muller");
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
    const text = paper(orderTicket(order, ctx)!);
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
      // Large print: the dish wraps at 24 characters.
      "2x  D12 - Ravioli di",
      "    gamberi al vapore",
      "(+ Salsa piccante)",
      "6 pezzi",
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
    expect(text).toContain("(+ Salsa piccante +0,50)");
    expect(text).toMatch(/Consegna\s+3,00 €/);
    expect(text).toMatch(/Mancia rider\s+2,00 €/);
    expect(text).toMatch(/TOTALE\s+23,50 €/);
    expect(text).toContain("Documento non fiscale");
  });

  it("prints only the station's categories", () => {
    const bar = paper(orderTicket(order, { ...ctx, station: "Bar", categoryIds: ["cat-drinks"] })!);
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

describe("comanda del pub (tavolo e asporto)", () => {
  const table: TicketOrder = {
    ...order,
    number: "LP-0012",
    fulfillment: "DINE_IN",
    staff: true,
    tableName: "Sala 1 · Tavolo 5",
    covers: 4,
    takenBy: "Marco",
    readyBy: null,
    customerName: "Sala 1 · Tavolo 5",
    customerPhone: null,
    address: null,
    addressDetails: null,
    riderNotes: null,
    kitchenNotes: "Prima le birre",
    items: [
      {
        quantity: 2,
        name: "Margherita",
        code: null,
        variant: null,
        modifiers: [
          { name: "Pomodoro", quantity: 1, unitPriceCents: 0, removed: true },
          { name: "Mozzarella fior di latte", quantity: 1, unitPriceCents: 100 },
        ],
        notes: "ben cotta",
        unitPriceCents: 650,
        lineTotalCents: 1300,
        categoryId: "cat-pizze",
      },
      {
        quantity: 3,
        name: "Moretti 66cl",
        code: null,
        variant: null,
        modifiers: [],
        notes: null,
        unitPriceCents: 400,
        lineTotalCents: 1200,
        categoryId: "cat-birre",
      },
    ],
    subtotalCents: 2500,
    deliveryFeeCents: 0,
    tipCents: 0,
    serviceFeeCents: 600,
    totalCents: 3100,
    toCollectCents: 3100,
  };

  it("pizzeria: tavolo, coperti, cameriere, senza e aggiunte, nessun prezzo", () => {
    const text = paper(orderTicket(table, { ...ctx, station: "Pizzeria", categoryIds: ["cat-pizze"] })!);
    for (const part of [
      "PIZZERIA",
      "T A V O L O",
      "Coperti: 4 · Cameriere: Marco",
      "2x  Margherita",
      "(+ Mozzarella fior",
      "(- POMODORO)",
      "! ben cotta",
      "NOTE ALLA COMANDA",
      "Prima le birre",
      "+ 1 prodotto su altre postazioni",
    ])
      expect(text).toContain(part);
    for (const absent of ["Moretti", "€", "6,50", "DA INCASSARE", "PRONTO ALLE", "Documento non fiscale"])
      expect(text).not.toContain(absent);
  });

  it("bancone: le sue bevande con i prezzi e il totale della comanda", () => {
    const text = renderText(
      orderTicket(table, { ...ctx, station: "Bancone", showPrices: true, categoryIds: ["cat-birre"] })!,
      opts,
    );
    expect(text).toMatch(/3x {4}4,00 Moretti 66cl +12,00\n/);
    expect(text).toMatch(/Totale Bancone\s+12,00 €/);
    expect(text).toMatch(/TOTALE COMANDA\s+31,00 €/);
    expect(text).toContain("Documento non fiscale");
    expect(text).not.toContain("Margherita");
  });

  it("tutta la comanda con i prezzi: coperto per persona", () => {
    const text = renderText(orderTicket(table, { ...ctx, station: "Cassa", showPrices: true })!, opts);
    // Too long for the dish line: what goes on, then what is left out, each bracket on its line.
    expect(text).toMatch(
      /2x {4}6,50 Margherita +13,00\n {11}\(\+ Mozzarella fior di\n {11}latte \+1,00\)\n {11}\(- POMODORO\)\n/,
    );
    expect(text).not.toContain("SENZA");
    expect(text).toMatch(/Coperto \(4\)\s+6,00 €/);
    expect(text).toMatch(/TOTALE\s+31,00 €/);
  });

  it("asporto: nome del cliente e ora del ritiro", () => {
    const text = renderText(
      orderTicket(
        {
          ...table,
          fulfillment: "PICKUP",
          tableName: null,
          covers: null,
          customerName: "Giulia",
          customerPhone: "+393331234567",
          scheduledFor: new Date("2026-12-01T20:30:00Z"),
        },
        ctx,
      )!,
      opts,
    );
    for (const part of [
      "A S P O R T O",
      "RITIRO ALLE 21:30",
      "Giulia",
      "Tel. +39 333 123 4567",
      "Cameriere: Marco",
    ])
      expect(text).toContain(part);
    expect(text).not.toContain("PROGRAMMATO");
    expect(text).not.toContain("DA INCASSARE");
  });

  it("annullata: dice il tavolo", () => {
    const text = renderText(cancellationTicket(table, ctx, null), opts);
    expect(text).toContain("SALA 1 · TAVOLO 5");
  });

  it("tolto: solo le righe tolte, e solo quelle della postazione", () => {
    const removed = [{ ...table.items[0]!, quantity: 1, lineTotalCents: 650 }, table.items[1]!];
    const text = renderText(removedTicket(table, removed, { ...ctx, categoryIds: null })!, opts);
    for (const part of [
      "T O L T O",
      "# L P - 0 0 1 2",
      "S A L A   1   ·   T A V O L O   5",
      "Non preparare:",
      "M a r g h e r i t a",
      "M o r e t t i",
      "Articoli tolti: 4",
    ])
      expect(text).toContain(part);
    const pizzeria = renderText(removedTicket(table, removed, { ...ctx, categoryIds: ["cat-pizze"] })!, opts);
    expect(pizzeria).toContain("M a r g h e r i t a");
    expect(pizzeria).not.toContain("M o r e t t i");
    expect(pizzeria).toContain("Articoli tolti: 1");
    // Nothing of it is made at the bar: no ticket.
    expect(removedTicket(table, removed, { ...ctx, categoryIds: ["cat-dolci"] })).toBeNull();
  });

  it("cambio: NON FARE PIÙ la vecchia, FAI INVECE la nuova", () => {
    const diavola = { ...table.items[0]!, quantity: 1, name: "Diavola", modifiers: [], notes: null };
    const margherita = { ...table.items[0]!, quantity: 1, modifiers: [], notes: null };
    const change = { ...table, number: "LP-0013", sequence: 2, items: [diavola] };
    const text = renderText(
      orderTicket(change, {
        ...ctx,
        showPrices: false,
        replaced: { from: ["LP-0012"], items: [margherita] },
      })!,
      opts,
    );
    for (const part of [
      "C A M B I O",
      "N O N   F A R E   P I Ù",
      "(comanda #LP-0012)",
      "F A I   I N V E C E",
    ])
      expect(text).toContain(part);
    expect(text).not.toContain("AGGIUNTA");
    // What not to make comes first, then the new dish.
    expect(text.indexOf("M a r g h e r i t a")).toBeGreaterThan(text.indexOf("N O N   F A R E"));
    expect(text.indexOf("M a r g h e r i t a")).toBeLessThan(text.indexOf("F A I   I N V E C E"));
    expect(text.indexOf("D i a v o l a")).toBeGreaterThan(text.indexOf("F A I   I N V E C E"));
    // Without lines of its own replaced, the station gets a plain addition.
    const plain = renderText(orderTicket(change, { ...ctx, showPrices: false, replaced: null })!, opts);
    expect(plain).not.toContain("N O N   F A R E");
    expect(plain).toContain("AGGIUNTA");
  });

  it("cambio: stampa tutto l'ordine corretto, al posto della comanda vecchia", () => {
    const margherita = { ...table.items[0]!, quantity: 1, modifiers: [], notes: null };
    const capricciosa = { ...margherita, name: "Capricciosa", lineTotalCents: 800, unitPriceCents: 800 };
    const beer = table.items[1]!;
    const diavola = { ...margherita, name: "Diavola", lineTotalCents: 700, unitPriceCents: 700 };
    const change = { ...table, number: "LP-0013", sequence: 2, items: [diavola] };
    const replaced = { from: ["LP-0012"], items: [margherita], kept: [capricciosa, beer] };
    const pizzeria = renderText(
      orderTicket(change, { ...ctx, showPrices: false, categoryIds: ["cat-pizze"], replaced })!,
      opts,
    );
    for (const part of [
      "C A M B I O",
      "N O N   F A R E   P I Ù",
      "O R D I N E   C O R R E T T O",
      "Fai questo al posto della comanda #LP-0012",
      "C a p r i c c i o s a",
      "D i a v o l a",
      "> >   N U O V O",
    ])
      expect(pizzeria).toContain(part);
    expect(pizzeria).not.toContain("F A I   I N V E C E");
    // Only what this station makes: the beer is at the bar.
    expect(pizzeria).not.toContain("M o r e t t i");
    expect(pizzeria).toContain("Articoli: 2");
    // The margherita only under "NON FARE PIÙ", before the corrected order.
    const corrected = pizzeria.slice(pizzeria.indexOf("O R D I N E   C O R R E T T O"));
    expect(corrected).not.toContain("M a r g h e r i t a");
    // Only the new dish is marked.
    expect(corrected.indexOf("> >   N U O V O")).toBeGreaterThan(corrected.indexOf("D i a v o l a"));
    expect(corrected.split("N U O V O").length - 1).toBe(1);

    // The bancone: everything, with the total of the corrected order.
    const bar = renderText(orderTicket(change, { ...ctx, showPrices: true, replaced })!, opts);
    expect(bar).toContain("Moretti");
    expect(bar).toMatch(/TOTALE ORDINE CORRETTO +\d/);
    const total = capricciosa.lineTotalCents + beer.lineTotalCents + diavola.lineTotalCents;
    expect(bar).toContain(`${(total / 100).toFixed(2).replace(".", ",")} €`);
  });

  it("ristampa unita: due comande del tavolo su un biglietto solo", () => {
    const [margherita, beer] = table.items as [TicketItem, TicketItem];
    const fries = {
      ...beer,
      name: "Patatine",
      quantity: 1,
      unitPriceCents: 350,
      lineTotalCents: 350,
      categoryId: "cat-antipasti",
    };
    const first = { ...table, number: "LP-0012", sequence: 1, items: [margherita, beer] };
    const second = {
      ...table,
      number: "LP-0015",
      sequence: 2,
      covers: null,
      kitchenNotes: null,
      placedAt: new Date("2026-12-01T19:10:00Z"),
      items: [{ ...margherita, quantity: 1, lineTotalCents: 650 }, fries],
      subtotalCents: 1000,
      serviceFeeCents: 0,
      totalCents: 1000,
    };
    const together = mergeTicketOrders([first, second]);
    expect(together.items.map((i) => [i.name, i.quantity, i.lineTotalCents])).toEqual([
      ["Margherita", 3, 1950],
      ["Moretti 66cl", 3, 1200],
      ["Patatine", 1, 350],
    ]);
    expect(together.totalCents).toBe(first.totalCents + 1000);
    expect(together.placedAt).toEqual(first.placedAt);

    const ctxMerged = { ...ctx, reprint: true, merged: ["LP-0012", "LP-0015"] };
    const bar = renderText(orderTicket(together, { ...ctxMerged, showPrices: true })!, opts);
    for (const part of ["*** RISTAMPA ***", "C O M A N D E   U N I T E", "#LP-0012, #LP-0015", "Coperti: 4"])
      expect(bar).toContain(part);
    expect(bar).not.toContain("A G G I U N T A");
    expect(bar).toMatch(/TOTALE +\d/);
    expect(bar).toContain(`${((first.totalCents + 1000) / 100).toFixed(2).replace(".", ",")} €`);
    // The pizzeria: the pizzas of both, the patatine with them (they go with pizzas).
    const sides = { categoryIds: ["cat-antipasti"], withCategoryIds: ["cat-pizze"] };
    const pizzeria = renderText(
      orderTicket(together, { ...ctxMerged, showPrices: false, categoryIds: ["cat-pizze"], sides })!,
      opts,
    );
    expect(pizzeria).toContain("P a t a t i n e");
    expect(pizzeria).toContain("Articoli: 4");
    expect(pizzeria).not.toContain("M o r e t t i");
  });

  it("antipasti in pizzeria solo insieme alle pizze", () => {
    const fries = { ...table.items[1]!, name: "Patatine", categoryId: "cat-antipasti" };
    const sides = { categoryIds: ["cat-antipasti"], withCategoryIds: ["cat-pizze"] };
    const pizzeria = { ...ctx, showPrices: false, categoryIds: ["cat-pizze"], sides };
    // Pizza and antipasti: both at the pizzeria.
    const withPizza = renderText(orderTicket({ ...table, items: [table.items[0]!, fries] }, pizzeria)!, opts);
    expect(withPizza).toContain("M a r g h e r i t a");
    expect(withPizza).toContain("P a t a t i n e");
    // Antipasti and drinks only: nothing for the pizzeria.
    expect(orderTicket({ ...table, items: [fries, table.items[1]!] }, pizzeria)).toBeNull();
  });

  describe("sezioni (antipasti, pizze, bibite) su un solo biglietto", () => {
    const dish = (
      name: string,
      quantity: number,
      priceCents: number,
      categoryId: string,
      section: string,
      position: number,
    ) => ({
      quantity,
      name,
      code: null,
      variant: null,
      modifiers: [],
      notes: null,
      unitPriceCents: priceCents,
      lineTotalCents: priceCents * quantity,
      categoryId,
      section: { name: section, position },
    });
    // Taken in a random order: the ticket puts them in menu order.
    const full: TicketOrder = {
      ...table,
      kitchenNotes: null,
      items: [
        dish("Coca Cola", 2, 300, "cat-bibite", "BIBITE", 7),
        dish("Margherita", 3, 650, "cat-classiche", "PIZZE", 2),
        dish("Bufala", 1, 900, "cat-bufala", "PIZZE", 4),
        dish("Moretti 66cl", 1, 400, "cat-birre", "BIRRE", 9),
        dish("Diavola", 1, 750, "cat-classiche", "PIZZE", 2),
        dish("Bruschette Classiche (6pz)", 1, 500, "cat-fredda", "ANTIPASTI", 0),
        dish("Patatine fritte", 1, 400, "cat-calda", "ANTIPASTI", 1),
      ],
    };
    const positions = (text: string, parts: string[]) =>
      parts.map((p) => {
        const at = text.indexOf(p);
        expect(at, p).toBeGreaterThanOrEqual(0);
        return at;
      });

    it("groups the dishes under headings in menu order", () => {
      const sections = ticketSections(full.items);
      expect(sections.map((s) => s.name)).toEqual(["ANTIPASTI", "PIZZE", "BIBITE", "BIRRE"]);
      // Classic pizzas before the ones with buffalo mozzarella, in the order they were taken.
      expect(sections[1]!.items.map((i) => i.name)).toEqual(["Margherita", "Diavola", "Bufala"]);
    });

    it("bancone: tutta la comanda, a sezioni, con i prezzi", () => {
      const text = renderText(orderTicket(full, { ...ctx, station: "Bancone", showPrices: true })!, opts);
      const at = positions(text, [
        "ANTIPASTI (2)\n",
        "Bruschette Classiche",
        "Patatine fritte",
        "PIZZE (5)\n",
        "Margherita",
        "Diavola",
        "Bufala",
        "BIBITE (2)\n",
        "Coca Cola",
        "BIRRE (1)\n",
        "Moretti 66cl",
        "TOTALE",
      ]);
      expect(at).toEqual([...at].sort((a, b) => a - b));
      expect(text).not.toContain("altre postazioni");
    });

    it("pizzeria: solo antipasti e pizze, senza prezzi, a caratteri doppi", () => {
      const doc = orderTicket(full, {
        ...ctx,
        station: "Pizzeria",
        categoryIds: ["cat-fredda", "cat-calda", "cat-classiche", "cat-bufala"],
      })!;
      const text = layout(doc, opts)
        .flatMap((l) => (l.kind === "line" ? [l.text] : []))
        .join("\n");
      // The dishes are printed double width and height, to be read from the oven.
      const margherita = layout(doc, opts).find((l) => l.kind === "line" && l.text.includes("Margherita"));
      expect(margherita).toMatchObject({ size: "big", bold: true });
      const at = positions(text, ["ANTIPASTI (2)\n", "Patatine fritte", "PIZZE (5)\n", "Bufala"]);
      expect(at).toEqual([...at].sort((a, b) => a - b));
      for (const absent of ["BIBITE", "Coca Cola", "Moretti", "€", "6,50"])
        expect(text).not.toContain(absent);
      expect(text).toContain("+ 2 prodotti su altre postazioni");
    });

    it("without sections the list stays as taken", () => {
      expect(ticketSections(table.items)).toEqual([{ name: null, items: table.items }]);
    });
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

  it("initializes, leaves Chinese mode, selects PC858 and cuts", () => {
    const bytes = [...renderEscPos(orderTicket(order, ctx)!, escpos)];
    expect(bytes.slice(0, 7)).toEqual([0x1b, 0x40, 0x1c, 0x2e, 0x1b, 0x74, 19]);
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

describe("chiusura di giornata", () => {
  const report = {
    from: "2026-12-04T17:00:00.000Z",
    to: "2026-12-05T00:40:00.000Z",
    comande: 14,
    tables: 6,
    takeaways: 3,
    covers: 21,
    salesCents: 41250,
    coversCents: 3150,
    items: 52,
    sections: [
      {
        name: "PIZZE",
        quantity: 18,
        totalCents: 14400,
        products: [
          { name: "Margherita", quantity: 10, totalCents: 6000 },
          { name: "Diavola", quantity: 8, totalCents: 8400 },
        ],
      },
      {
        name: "BIRRE",
        quantity: 12,
        totalCents: 6000,
        products: [{ name: "Moretti 66cl", quantity: 12, totalCents: 6000 }],
      },
    ],
    cancelled: { comande: 1, totalCents: 800 },
    payments: { bills: 8, cashCents: 25000, cardCents: 12250, totalCents: 37250 },
    unrecorded: { count: 0, totalCents: 0, labels: [] },
    stillOpen: { count: 1, totalCents: 4000, labels: ["Sala 1 · Tavolo 5"] },
  };

  it("conta comande e prodotti per titolo, venduto e incassato", () => {
    const text = renderText(
      dayCloseTicket(
        report,
        { number: 12, closedByName: "Michael" },
        {
          restaurantName: "Le Palme Pub",
          timeZone: "Europe/Rome",
          printedAt: new Date("2026-12-05T00:40:00Z"),
        },
      ),
      opts,
    );
    expect(text).toContain("Chiusura n. 12");
    expect(text).toContain("Dal 04/12, 18:00 al 05/12, 01:40");
    expect(text).toMatch(/P I Z Z E {2}\( 1 8 \)|PIZZE \(18\)/);
    expect(text).toMatch(/10x +Margherita +60,00/);
    expect(text).toMatch(/12x +Moretti 66cl +60,00/);
    expect(text).toMatch(/Contanti +250,00/);
    expect(text).toMatch(/Carta \(POS\) +122,50/);
    expect(text).toContain("ANCORA APERTI: 1");
    expect(text).toContain("Sala 1 · Tavolo 5");
    expect(text).toContain("Chiusura di Michael");
    expect(text).not.toContain("SENZA PAGAMENTO");
  });

  it("chiusura automatica e conti chiusi senza pagamento", () => {
    const text = renderText(
      dayCloseTicket(
        {
          ...report,
          unrecorded: { count: 1, totalCents: 4000, labels: ["Sala 1 · Tavolo 5"] },
          stillOpen: { count: 0, totalCents: 0, labels: [] },
        },
        { number: 13, closedByName: "Chiusura automatica", automatic: true, reprint: true },
        {
          restaurantName: "Le Palme Pub",
          timeZone: "Europe/Rome",
          printedAt: new Date("2026-12-05T05:00:00Z"),
        },
      ),
      opts,
    );
    expect(text).toContain("* COPIA *");
    expect(text).toContain("CHIUSI SENZA PAGAMENTO: 1");
    expect(text).toContain("Chiusura automatica");
    expect(text).not.toContain("ANCORA APERTI");
  });
});

describe("pizza familiare e metà e metà", () => {
  const pizza = (item: Partial<TicketItem>): TicketItem => ({
    quantity: 1,
    name: "Pizza",
    code: null,
    variant: null,
    modifiers: [],
    notes: null,
    unitPriceCents: 1600,
    lineTotalCents: 1600,
    categoryId: "cat-pizze",
    section: { name: "PIZZE", position: 1 },
    ...item,
  });
  const familiare = pizza({
    name: "Capricciosa / Cuddiruni (Rosso o Bianco)",
    family: true,
    modifiers: [{ name: "Patatine", quantity: 1, unitPriceCents: 150 }],
    halves: [
      { name: "Capricciosa", modifiers: [{ name: "Olive", quantity: 1, unitPriceCents: 0, removed: true }] },
      { name: "Cuddiruni bianco", modifiers: [{ name: "Carciofi", quantity: 1, unitPriceCents: 100 }] },
    ],
  });
  const lines = (items: TicketItem[], showPrices: boolean) =>
    layout(orderTicket({ ...order, items }, { ...ctx, showPrices })!, opts).flatMap((l) =>
      l.kind === "line" ? [l.text.trimEnd()] : [],
    );

  it("in pizzeria: FAMILIARE ->, poi una metà sotto l'altra con quello che si toglie e si aggiunge", () => {
    const text = lines([familiare], false);
    const at = text.indexOf("1x  FAMILIARE ->");
    expect(text.slice(at, at + 6)).toEqual([
      "1x  FAMILIARE ->",
      "    1/2 Capricciosa",
      "        (- OLIVE)",
      "    1/2 Cuddiruni bianco",
      "        (+ Carciofi)",
      "    (+ Patatine)",
    ]);
    expect(text.join("\n")).not.toMatch(/metà|Rosso o Bianco|SENZA/);
  });

  it("«1 Capricciosa (+ 3x Wurstel interi) (- MOZZARELLA IN METÀ PIZZA)»: mai «SENZA»", () => {
    const capricciosa = pizza({
      name: "Capricciosa",
      unitPriceCents: 1100,
      lineTotalCents: 1100,
      modifiers: [
        { name: "Wurstel interi", quantity: 3, unitPriceCents: 100 },
        { name: "Mozzarella in metà pizza", quantity: 1, unitPriceCents: 0, removed: true },
      ],
    });
    const kitchen = lines([capricciosa], false);
    const at = kitchen.indexOf("1x  Capricciosa");
    expect(kitchen.slice(at, at + 5)).toEqual([
      "1x  Capricciosa",
      "    (+ 3x Wurstel",
      "    interi)",
      "    (- MOZZARELLA IN",
      "    METÀ PIZZA)",
    ]);
    expect(lines([capricciosa], true).join("\n")).toMatch(
      /1x +11,00 Capricciosa +11,00\n {11}\(\+ 3x Wurstel interi \+3,00\)\n {11}\(- MOZZARELLA IN METÀ PIZZA\)\n/,
    );
    // When it fits, all on the dish line.
    const short = pizza({
      name: "Margherita",
      modifiers: [{ name: "Olive", quantity: 1, unitPriceCents: 0, removed: true }],
    });
    expect(lines([short], false)).toContain("1x  Margherita (- OLIVE)");
    expect([...kitchen, ...lines([short], true)].join("\n")).not.toContain("SENZA");
  });

  it("al bancone col prezzo; le metà accanto a FAMILIARE -> quando ci stanno", () => {
    const text = lines([familiare], true).join("\n");
    expect(text).toMatch(/1x +16,00 FAMILIARE -> +16,00\n +1\/2 Capricciosa \(- OLIVE\)\n/);
    expect(text).toContain("(+ Carciofi +1,00)");
    const short = lines(
      [
        pizza({
          name: "Margherita / Napoli",
          family: true,
          halves: [
            { name: "Margherita", modifiers: [] },
            { name: "Napoli", modifiers: [] },
          ],
        }),
      ],
      true,
    );
    const at = short.findIndex((l) => l.includes("FAMILIARE ->"));
    expect(short[at]).toMatch(/^1x +16,00 FAMILIARE -> 1\/2 Margherita +16,00$/);
    expect(short[at + 1]).toBe(`${" ".repeat(short[at]!.indexOf("1/2"))}1/2 Napoli`);
  });

  it("metà e metà normale: le metà senza FAMILIARE; unendo le comande, familiari diverse restano due", () => {
    const half = pizza({
      name: "Margherita / Napoli",
      halves: [
        { name: "Margherita", modifiers: [] },
        { name: "Napoli", modifiers: [] },
      ],
    });
    const text = lines([half], false);
    expect(text).toContain("1x  1/2 Margherita");
    expect(text).toContain("    1/2 Napoli");
    expect(text.join("\n")).not.toContain("FAMILIARE");
    const other = {
      ...familiare,
      halves: [familiare.halves![0]!, { name: "Cuddiruni bianco", modifiers: [] }],
    };
    const merged = (items: TicketItem[]) =>
      mergeTicketOrders(items.map((i) => ({ ...order, items: [i] }))).items.map((i) => i.quantity);
    expect(merged([familiare, other])).toEqual([1, 1]);
    expect(merged([familiare, { ...familiare }])).toEqual([2]);
  });
});
