import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { request as playwrightRequest, type APIRequestContext } from "@playwright/test";
import { startFakePrinter, type FakePrinter } from "../../test/fake-printer";
import { admin, deviceHeaders, expect, ORIGIN, signInApi, staff, test } from "../helpers";

/**
 * Comande end to end: a waiter takes an order on the phone ("Nuova comanda"), the real local print
 * service (public/stampa/lepalme-stampa.mjs) collects the tickets from this server and prints them
 * on two fake Epson TM-T20III on the network: the bar (drinks, with prices) and the pizzeria (food,
 * no prices).
 */

const json = { "Content-Type": "application/json", Origin: ORIGIN };
const SCRIPT = path.resolve(__dirname, "../../public/stampa/lepalme-stampa.mjs");

async function ok<T>(res: Awaited<ReturnType<APIRequestContext["get"]>>): Promise<T> {
  expect(res.ok(), `${res.url()} → ${res.status()} ${await res.text()}`).toBeTruthy();
  return (await res.json()) as T;
}

interface Menu {
  categories: {
    id: string;
    name: string;
    products: { id: string; name: string; priceCents: number; ingredients: string[] }[];
  }[];
  rooms: { id: string; name: string; tables: { id: string; label: string }[] }[];
  coverChargeCents: number;
}

function product(menu: Menu, name: string) {
  const found = menu.categories.flatMap((c) => c.products).find((p) => p.name === name);
  expect(found, `${name} nel menu`).toBeTruthy();
  return found!;
}

const DRINKS = [
  "Bibite",
  "Birre 33 cl",
  "Birre 66 cl",
  "Aperitivi",
  "Cocktail internazionali",
  "Combo aperitivo",
  "Alcool",
];

test.describe("Stampa delle comande", () => {
  let fakes: FakePrinter[] = [];
  let agent: ChildProcess | null = null;
  let dir: string;
  let ids: { agentId: string; printerIds: string[] } | null = null;

  test.afterAll(async ({ request }) => {
    agent?.kill();
    for (const fake of fakes) await fake.close();
    if (ids) {
      await signInApi(request, admin());
      for (const id of ids.printerIds)
        await request.delete(`/api/v1/admin/printing/printers/${id}`, { headers: json });
      await request.delete(`/api/v1/admin/printing/agents/${ids.agentId}`, { headers: json });
    }
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  test("comanda dal telefono → bancone con prezzi, pizzeria senza, una volta sola", async ({ request }) => {
    test.setTimeout(180_000);
    const bar = await startFakePrinter();
    const pizzeria = await startFakePrinter();
    fakes = [bar, pizzeria];
    await signInApi(request, admin());
    const menu = await ok<Menu>(await request.get("/api/v1/admin/orders/menu"));
    const drinks = menu.categories.filter((c) => DRINKS.includes(c.name)).map((c) => c.id);
    const food = menu.categories.filter((c) => !DRINKS.includes(c.name)).map((c) => c.id);
    expect(drinks.length).toBe(DRINKS.length);

    const created = await ok<{ token: string; agent: { id: string } }>(
      await request.post("/api/v1/admin/printing/agents", { data: { name: "E2E computer" }, headers: json }),
    );
    expect(created.token).toMatch(/^dps_/);
    const barPrinter = await ok<{ id: string }>(
      await request.post("/api/v1/admin/printing/printers", {
        data: {
          name: "Bancone",
          role: "KITCHEN",
          model: "epson-tm-t20iii",
          agentId: created.agent.id,
          transport: "tcp",
          host: "127.0.0.1",
          port: bar.port,
          categoryIds: drinks,
          showPrices: true,
          printCancellations: true,
        },
        headers: json,
      }),
    );
    const pizzaPrinter = await ok<{ id: string }>(
      await request.post("/api/v1/admin/printing/printers", {
        data: {
          name: "Pizzeria",
          role: "KITCHEN",
          model: "epson-tm-t20iii",
          agentId: created.agent.id,
          transport: "tcp",
          host: "127.0.0.1",
          port: pizzeria.port,
          categoryIds: food,
          showPrices: false,
          printCancellations: true,
        },
        headers: json,
      }),
    );
    ids = { agentId: created.agent.id, printerIds: [barPrinter.id, pizzaPrinter.id] };

    // Only print computers with a valid key get tickets.
    const refused = await request.post("/api/v1/print-agent/sync", {
      data: {},
      headers: { Authorization: "Bearer dps_non-valida", "Content-Type": "application/json" },
    });
    expect(refused.status()).toBe(401);

    dir = fs.mkdtempSync(path.join(os.tmpdir(), "lepalme-stampa-e2e-"));
    fs.writeFileSync(
      path.join(dir, "config.json"),
      JSON.stringify({
        server: ORIGIN,
        token: created.token,
        statusPort: 47000 + Math.floor(Math.random() * 900),
        scanTargets: ["127.0.0.1"],
        scanPorts: [bar.port, pizzeria.port],
      }),
    );
    agent = spawn(process.execPath, [SCRIPT, "servizio"], {
      env: { ...process.env, LEPALME_STAMPA_DIR: dir },
      stdio: "ignore",
    });
    const atBar = () => bar.printed().toString("latin1");
    const atPizzeria = () => pizzeria.printed().toString("latin1");

    await expect
      .poll(async () => {
        const o = await ok<{
          agents: { id: string; state: string }[];
          printers: { id: string; status: string }[];
        }>(await request.get("/api/v1/admin/printing"));
        const a = o.agents.find((x) => x.id === created.agent.id);
        const states = [barPrinter.id, pizzaPrinter.id].map(
          (id) => o.printers.find((x) => x.id === id)?.status,
        );
        return `${a?.state}/${states.join("+")}`;
      })
      .toBe("online/ONLINE+ONLINE");

    await ok(await request.post(`/api/v1/admin/printing/printers/${barPrinter.id}/test`, { headers: json }));
    await expect.poll(atBar).toContain("STAMPA DI PROVA");

    // A waiter takes the comanda of table 5 in Sala 1 on the phone.
    const waiter = await playwrightRequest.newContext({ baseURL: ORIGIN, extraHTTPHeaders: deviceHeaders() });
    await signInApi(waiter, staff());
    const sala1 = menu.rooms.find((r) => r.name === "Sala 1")!;
    const table5 = sala1.tables.find((t) => t.label === "5")!;
    const margherita = product(menu, "Margherita");
    const moretti = product(menu, "Moretti 66cl");
    const comanda = {
      idempotencyKey: `e2e-${crypto.randomUUID()}`,
      mode: "TABLE",
      tableId: table5.id,
      covers: 2,
      notes: "Prima le birre",
      lines: [
        {
          productId: margherita.id,
          quantity: 2,
          removed: ["Pomodoro"],
          extras: [{ name: "Mozzarella fior di latte", priceCents: 100 }],
          notes: "ben cotta",
        },
        { productId: moretti.id, quantity: 3 },
      ],
    };
    const order = await ok<{ orderId: string; number: string; totalCents: number; printers: number }>(
      await waiter.post("/api/v1/admin/orders", { data: comanda, headers: json }),
    );
    expect(order.printers).toBe(2);
    // Sent twice (double tap, retry): one order.
    const again = await ok<{ number: string }>(
      await waiter.post("/api/v1/admin/orders", { data: comanda, headers: json }),
    );
    expect(again.number).toBe(order.number);

    await expect.poll(atBar, { timeout: 15_000 }).toContain(`#${order.number}`);
    await expect.poll(atPizzeria, { timeout: 15_000 }).toContain(`#${order.number}`);
    const barTicket = atBar();
    const beers = ((3 * moretti.priceCents) / 100).toFixed(2).replace(".", ",");
    for (const part of ["BANCONE", "SALA 1", "TAVOLO 5", "Coperti: 2", "Moretti 66cl", "TOTALE COMANDA"])
      expect(barTicket).toContain(part);
    // Bar copy: unit price and line total, then what the bar serves and the whole comanda.
    expect(barTicket).toMatch(new RegExp(`3x +[0-9,]+ Moretti 66cl +${beers}\n`));
    expect(barTicket).toMatch(new RegExp(`Totale Bancone +${beers}`));
    expect(barTicket).not.toContain("Margherita");
    const pizzaTicket = atPizzeria();
    for (const part of [
      "PIZZERIA",
      "TAVOLO 5",
      "2x  Margherita",
      "(+ Mozzarella fior",
      "(- POMODORO)",
      "! ben cotta",
      "NOTE ALLA COMANDA",
      "Prima le birre",
    ])
      expect(pizzaTicket).toContain(part);
    for (const absent of ["Moretti", "TOTALE", "Documento non fiscale", "DA INCASSARE", "SENZA"])
      expect(pizzaTicket).not.toContain(absent);
    await expect
      .poll(async () => {
        const { jobs } = await ok<{ jobs: { printerId: string; status: string; confirmed: boolean }[] }>(
          await request.get(`/api/v1/admin/orders/${order.orderId}/print`),
        );
        return jobs
          .map((j) => `${j.printerId === barPrinter.id ? "bar" : "pizzeria"}:${j.status}:${j.confirmed}`)
          .sort()
          .join(",");
      })
      .toBe("bar:PRINTED:true,pizzeria:PRINTED:true");

    // Out of paper in the pizzeria: nothing is sent, the staff is told, it prints once paper is back.
    pizzeria.setStatus({ s1: 0x1a, s2: 0x32, s3: 0x12, s4: 0x72 });
    const pickupAt = new Date(Date.now() + 45 * 60_000);
    const takeaway = await ok<{ orderId: string; number: string; printers: number }>(
      await waiter.post("/api/v1/admin/orders", {
        data: {
          idempotencyKey: `e2e-${crypto.randomUUID()}`,
          mode: "TAKEAWAY",
          customerName: "Giulia Asporto",
          customerPhone: "333 123 4567",
          pickupAt: pickupAt.toISOString(),
          lines: [
            { productId: margherita.id, quantity: 1 },
            // Made rosso: the ticket says "Cuddiruni rosso", not the brackets and "+ Rosso" again.
            {
              productId: product(menu, "Cuddiruni (Rosso o Bianco)").id,
              quantity: 1,
              extras: [{ name: "Rosso", priceCents: 0 }],
            },
          ],
        },
        headers: json,
      }),
    );
    expect(takeaway.printers).toBe(1);
    await expect
      .poll(async () => {
        const board = await ok<{ printAlerts: { printerId: string; message: string }[] }>(
          await request.get("/api/v1/admin/kitchen"),
        );
        return board.printAlerts
          .filter((a) => a.printerId === pizzaPrinter.id)
          .map((a) => a.message)
          .join(" | ");
      })
      .toContain("Carta finita");
    expect(atPizzeria()).not.toContain(`#${takeaway.number}`);
    pizzeria.setStatus({ s1: 0x12, s2: 0x12, s3: 0x12, s4: 0x12 });
    await expect.poll(atPizzeria, { timeout: 30_000 }).toContain(`#${takeaway.number}`);
    const time = new Intl.DateTimeFormat("it-IT", {
      hour: "2-digit",
      minute: "2-digit",
      timeZone: "Europe/Rome",
    }).format(pickupAt);
    for (const part of ["ASPORTO", "Giulia Asporto", "Tel. +39 333 123 4567"])
      expect(atPizzeria()).toContain(part);
    expect(atPizzeria()).toMatch(/1x +Cuddiruni rosso\r?\n/);
    for (const absent of ["Rosso o Bianco", "+ Rosso"]) expect(atPizzeria()).not.toContain(absent);
    // A pickup after midnight (test run late in the evening) also carries the day: "RITIRO SAB 05/12 ALLE 00:10".
    expect(atPizzeria()).toMatch(new RegExp(`RITIRO (\\S+ \\d\\d/\\d\\d )?ALLE ${time}`));
    // Nothing to drink: the bar prints nothing.
    expect(atBar()).not.toContain(`#${takeaway.number}`);

    // Reprint on request; cancellation tells both stations.
    await ok(
      await request.post(`/api/v1/admin/orders/${order.orderId}/print`, {
        data: { printerId: null },
        headers: json,
      }),
    );
    await expect.poll(atPizzeria).toContain("*** RISTAMPA ***");
    await ok(
      await request.post(`/api/v1/admin/orders/${order.orderId}/commands`, {
        data: { command: "CANCEL", reason: "Prova di annullamento" },
        headers: json,
      }),
    );
    await expect.poll(atBar).toContain("ORDINE ANNULLATO");
    await expect.poll(atPizzeria).toContain("ORDINE ANNULLATO");

    // Each comanda printed automatically exactly once per station.
    const copies = (text: string, n: string) => text.split(`#${n}`).length - 1;
    expect(copies(atPizzeria(), takeaway.number)).toBe(1);
    // Table order: ticket + reprint + cancellation on each station.
    expect(copies(atPizzeria(), order.number)).toBe(3);
    expect(copies(atBar(), order.number)).toBe(3);

    // "Scrivi qui" and a corrected price: a pizza not on the menu goes to the pizzeria under PIZZE, a
    // drink written by hand to the bar; the Moretti at the price the waiter typed, a free lemon on top.
    const pizze = menu.categories.find((c) => c.name === "Pizze classiche")!;
    const aperitivi = menu.categories.find((c) => c.name === "Aperitivi")!;
    const table6 = sala1.tables.find((t) => t.label === "6")!;
    const written = await ok<{ orderId: string; number: string; totalCents: number; printers: number }>(
      await waiter.post("/api/v1/admin/orders", {
        data: {
          idempotencyKey: `e2e-${crypto.randomUUID()}`,
          mode: "TABLE",
          tableId: table6.id,
          lines: [
            { productId: null, name: "Pizza al metro", priceCents: 1500, categoryId: pizze.id, quantity: 1 },
            {
              productId: null,
              name: "Amaro della casa",
              priceCents: 300,
              categoryId: aperitivi.id,
              quantity: 2,
            },
            {
              productId: moretti.id,
              priceCents: 450,
              quantity: 1,
              extras: [{ name: "Limone", priceCents: 0 }],
            },
          ],
        },
        headers: json,
      }),
    );
    expect(written.totalCents).toBe(1500 + 2 * 300 + 450);
    expect(written.printers).toBe(2);
    await expect.poll(atPizzeria, { timeout: 15_000 }).toContain(`#${written.number}`);
    await expect.poll(atBar, { timeout: 15_000 }).toContain(`#${written.number}`);
    const pizzaPart = atPizzeria().slice(atPizzeria().lastIndexOf(`#${written.number}`) - 400);
    expect(pizzaPart).toContain("Pizza al metro");
    expect(pizzaPart).toContain("PIZZE");
    expect(pizzaPart).not.toContain("Amaro della casa");
    const barPart = atBar().slice(atBar().lastIndexOf(`#${written.number}`) - 400);
    expect(barPart).toContain("Amaro della casa");
    // What goes on beside the name when it fits there; the lemon is free, so no price.
    expect(barPart).toMatch(/1x +4,50 Moretti 66cl \(\+ Limone\) +4,50/);
    expect(barPart).not.toContain("Pizza al metro");

    // A hand-written line needs a name and a price.
    const invalid = await waiter.post("/api/v1/admin/orders", {
      data: {
        idempotencyKey: `e2e-${crypto.randomUUID()}`,
        mode: "TAKEAWAY",
        lines: [{ productId: null, name: "", quantity: 1 }],
      },
      headers: json,
    });
    expect(invalid.status()).toBe(422);
    await waiter.dispose();
  });
});
