import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { request as playwrightRequest, type APIRequestContext } from "@playwright/test";
import { startFakePrinter, type FakePrinter } from "../../test/fake-printer";
import { admin, deviceHeaders, expect, ORIGIN, signInApi, staff, test } from "../helpers";

/**
 * Open tables and takeaways ("conti") and the end of the day, end to end with the real print
 * service and two fake printers: the bancone (whole comanda, prices) and the pizzeria (pizzas, and
 * the antipasti only together with pizzas).
 *  - a table keeps its bill: every addition prints, marked "AGGIUNTA";
 *  - a takeaway prints its first comanda; an addition prints only with something to prepare;
 *  - a takeaway that sits down moves to a table (nothing prints, on hold), a change of table prints
 *    "SPOSTATO" at the stations;
 *  - bills are paid cash, card or both; the "chiusura" reports and prints the day at the bancone.
 */

const json = { "Content-Type": "application/json", Origin: ORIGIN };
const SCRIPT = path.resolve(__dirname, "../../public/stampa/lepalme-stampa.mjs");
const PIZZE = ["Pizze classiche", "Pizze speciali", "Pizze con bufala"];
const ANTIPASTI = ["Stuzzicheria fredda", "Stuzzicheria calda"];

type Res = Awaited<ReturnType<APIRequestContext["get"]>>;
async function ok<T>(res: Res): Promise<T> {
  expect(res.ok(), `${res.url()} → ${res.status()} ${await res.text()}`).toBeTruthy();
  return (await res.json()) as T;
}

interface Menu {
  categories: {
    id: string;
    name: string;
    products: { id: string; name: string; priceCents: number; takeawayPriceCents: number | null }[];
  }[];
  rooms: { id: string; name: string; tables: { id: string; label: string }[] }[];
  coverChargeCents: number;
}
interface Result {
  orderId: string;
  number: string;
  totalCents: number;
  printers: number;
  tabId: string;
  tabKind: "TABLE" | "TAKEAWAY";
  sequence: number;
  label: string;
}
interface Tab {
  id: string;
  kind: "TABLE" | "TAKEAWAY";
  label: string;
  covers: number;
  comande: number;
  totalCents: number;
  paidCents?: number;
  paidCovers?: number;
  payments?: {
    id: string;
    cashCents: number;
    cardCents: number;
    lines: { name: string; quantity: number }[];
  }[];
  paidCashCents?: number | null;
  paidCardCents?: number | null;
  closedAt?: string | null;
  orders?: {
    id: string;
    number: string;
    sequence: number;
    cancelled: boolean;
    replaced?: string | null;
    serviceFeeCents: number;
    totalCents: number;
    items: { id: string; name: string; quantity: number; paidQuantity: number; lineTotalCents: number }[];
  }[];
}

test.describe("Conti aperti e chiusura di giornata", () => {
  let fakes: FakePrinter[] = [];
  let agent: ChildProcess | null = null;
  let dir = "";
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

  test("tavolo con aggiunte, asporto, spostamento, conto e chiusura", async ({ request }) => {
    test.setTimeout(240_000);
    const bar = await startFakePrinter();
    const pizzeria = await startFakePrinter();
    fakes = [bar, pizzeria];
    await signInApi(request, admin());
    const menu = await ok<Menu>(await request.get("/api/v1/admin/orders/menu"));
    const pizze = menu.categories.filter((c) => PIZZE.includes(c.name)).map((c) => c.id);
    const antipasti = menu.categories.filter((c) => ANTIPASTI.includes(c.name)).map((c) => c.id);
    expect(pizze.length + antipasti.length).toBe(PIZZE.length + ANTIPASTI.length);
    const find = (name: string) => {
      const p = menu.categories.flatMap((c) => c.products).find((x) => x.name === name);
      expect(p, `${name} nel menu`).toBeTruthy();
      return p!;
    };
    const margherita = find("Margherita");
    const napoli = find("Napoli");
    const moretti = find("Moretti 66cl");
    const coca = find("Coca Cola");
    const bruschette = find("Bruschette Classiche (6pz)");
    const sala1 = menu.rooms.find((r) => r.name === "Sala 1")!;
    const table = (label: string) => sala1.tables.find((t) => t.label === label)!;

    // Bills left open by earlier runs are closed: every run starts with free tables.
    const before = await ok<{ tabs: Tab[] }>(await request.get("/api/v1/admin/tabs"));
    for (const t of before.tabs)
      await ok(
        await request.post(`/api/v1/admin/tabs/${t.id}/close`, { data: { method: "CASH" }, headers: json }),
      );

    // Print computer and the two stations.
    const created = await ok<{ token: string; agent: { id: string } }>(
      await request.post("/api/v1/admin/printing/agents", { data: { name: "E2E conti" }, headers: json }),
    );
    const printer = (
      name: string,
      port: number,
      categoryIds: string[],
      showPrices: boolean,
      extra: Record<string, unknown> = {},
    ) =>
      request
        .post("/api/v1/admin/printing/printers", {
          data: {
            name,
            role: "KITCHEN",
            model: "epson-tm-t20iii",
            agentId: created.agent.id,
            transport: "tcp",
            host: "127.0.0.1",
            port,
            categoryIds,
            showPrices,
            ...extra,
          },
          headers: json,
        })
        .then((r) => ok<{ id: string }>(r));
    const barPrinter = await printer("Bancone", bar.port, [], true);
    // Antipasti at the pizzeria only together with pizzas.
    const pizzaPrinter = await printer("Pizzeria", pizzeria.port, pizze, false, {
      sideCategoryIds: antipasti,
      sideWithCategoryIds: pizze,
    });
    ids = { agentId: created.agent.id, printerIds: [barPrinter.id, pizzaPrinter.id] };
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "lepalme-conti-e2e-"));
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
    await expect
      .poll(async () => {
        const o = await ok<{
          agents: { id: string; state: string }[];
          printers: { id: string; status: string }[];
        }>(await request.get("/api/v1/admin/printing"));
        return [
          o.agents.find((a) => a.id === created.agent.id)?.state,
          ...[barPrinter.id, pizzaPrinter.id].map((id) => o.printers.find((p) => p.id === id)?.status),
        ].join("/");
      })
      .toBe("online/ONLINE/ONLINE");
    const atBar = () => bar.printed().toString("latin1");
    const atPizzeria = () => pizzeria.printed().toString("latin1");

    const waiter = await playwrightRequest.newContext({ baseURL: ORIGIN, extraHTTPHeaders: deviceHeaders() });
    await signInApi(waiter, staff());
    const send = (data: Record<string, unknown>) =>
      waiter
        .post("/api/v1/admin/orders", {
          data: { idempotencyKey: `e2e-${crypto.randomUUID()}`, ...data },
          headers: json,
        })
        .then((r) => ok<Result>(r));

    // ---- Table 8: first comanda, then an addition: both print, the second as "AGGIUNTA".
    const first = await send({
      mode: "TABLE",
      tableId: table("8").id,
      covers: 3,
      lines: [
        { productId: margherita.id, quantity: 2 },
        { productId: moretti.id, quantity: 2 },
      ],
    });
    expect(first).toMatchObject({ sequence: 1, tabKind: "TABLE", label: "Sala 1 · Tavolo 8", printers: 2 });
    const addition = await send({
      mode: "TABLE",
      tableId: table("8").id,
      covers: null,
      lines: [
        { productId: napoli.id, quantity: 1 },
        { productId: coca.id, quantity: 1 },
      ],
    });
    expect(addition).toMatchObject({ sequence: 2, tabId: first.tabId, printers: 2 });
    // The coperto is charged once, on the first comanda.
    expect(addition.totalCents).toBe(napoli.priceCents + coca.priceCents);
    await expect.poll(atBar, { timeout: 20_000 }).toContain(`#${addition.number}`);
    await expect.poll(atPizzeria, { timeout: 20_000 }).toContain(`#${addition.number}`);
    const barAddition = atBar().slice(atBar().lastIndexOf("BANCONE"));
    for (const part of ["AGGIUNTA", "TOTALE TAVOLO", "Napoli", "Coca Cola"])
      expect(barAddition).toContain(part);
    expect(atPizzeria().slice(atPizzeria().lastIndexOf("PIZZERIA"))).toContain("AGGIUNTA");

    // The waiter sees the open table with both comande.
    const open = await ok<{ tabs: Tab[] }>(await waiter.get("/api/v1/admin/tabs"));
    const tab8 = open.tabs.find((t) => t.id === first.tabId)!;
    expect(tab8).toMatchObject({ kind: "TABLE", comande: 2, covers: 3 });
    expect(tab8.totalCents).toBe(first.totalCents + addition.totalCents);

    // "Ristampa" of both comande on one ticket ("unite") at the bancone: one ticket, all together.
    const merged = await ok<{ comande: number; printers: number }>(
      await waiter.post(`/api/v1/admin/tabs/${first.tabId}/print`, {
        data: { orderIds: [addition.orderId, first.orderId], printerId: barPrinter.id, merge: true },
        headers: json,
      }),
    );
    expect(merged).toEqual({ comande: 2, printers: 1 });
    await expect.poll(atBar, { timeout: 20_000 }).toContain("COMANDE UNITE");
    const barMerged = atBar().slice(atBar().lastIndexOf("RISTAMPA"));
    for (const part of [
      `#${first.number}, #${addition.number}`,
      "Margherita",
      "Moretti",
      "Napoli",
      "Coca Cola",
      "Coperti: 3",
    ])
      expect(barMerged).toContain(part);
    // The whole table's total (the € sign is in the printer's code page).
    expect(barMerged).toMatch(new RegExp(`TOTALE +${(tab8.totalCents / 100).toFixed(2).replace(".", ",")}`));
    expect(barMerged).not.toContain("AGGIUNTA");

    // ---- A takeaway without a name: the first comanda prints; a drink added later does not; a pizza does.
    const takeaway = await send({ mode: "TAKEAWAY", lines: [{ productId: margherita.id, quantity: 1 }] });
    expect(takeaway).toMatchObject({
      sequence: 1,
      tabKind: "TAKEAWAY",
      label: `Asporto ${takeaway.number}`,
      printers: 2,
    });
    const drink = await send({
      mode: "TAKEAWAY",
      tabId: takeaway.tabId,
      lines: [{ productId: coca.id, quantity: 2 }],
    });
    expect(drink).toMatchObject({ sequence: 2, tabId: takeaway.tabId, printers: 0 });
    // To take away the drinks cost less: €1.80 instead of €2.
    expect(coca.takeawayPriceCents).toBe(180);
    expect(drink.totalCents).toBe(2 * 180);
    const pizza = await send({
      mode: "TAKEAWAY",
      tabId: takeaway.tabId,
      lines: [{ productId: napoli.id, quantity: 1 }],
    });
    expect(pizza).toMatchObject({ sequence: 3, printers: 2 });
    await expect.poll(atBar, { timeout: 20_000 }).toContain(`#${pizza.number}`);
    await expect.poll(atPizzeria, { timeout: 20_000 }).toContain(`#${pizza.number}`);
    expect(atBar()).not.toContain(`#${drink.number}`);
    expect(atPizzeria()).not.toContain(`#${drink.number}`);

    // ---- The takeaway customers sit down: not at table 8 (taken), at table 9.
    const busy = await waiter.post(`/api/v1/admin/tabs/${takeaway.tabId}/move`, {
      data: { mode: "TABLE", tableId: table("8").id },
      headers: json,
    });
    expect(busy.status()).toBe(409);
    const moved = await ok<Tab>(
      await waiter.post(`/api/v1/admin/tabs/${takeaway.tabId}/move`, {
        data: { mode: "TABLE", tableId: table("9").id, covers: 2 },
        headers: json,
      }),
    );
    expect(moved).toMatchObject({ kind: "TABLE", label: "Sala 1 · Tavolo 9", covers: 2, comande: 3 });
    // Coperto on its first comanda, added to the bill.
    expect(moved.orders![0]!.serviceFeeCents).toBe(2 * menu.coverChargeCents);
    // Sitting down, the drinks take the price served at the table.
    const drinkLine = moved.orders!.find((o) => o.number === drink.number)!.items[0]!;
    expect(drinkLine.lineTotalCents).toBe(2 * coca.priceCents);
    expect(moved.orders!.find((o) => o.number === drink.number)!.totalCents).toBe(2 * coca.priceCents);
    // Takeaway to table prints nothing (on hold until the owner decides).
    await new Promise((r) => setTimeout(r, 3_000));
    expect(atBar()).not.toContain("SPOSTATO");
    expect(atPizzeria()).not.toContain("SPOSTATO");
    // A change of table does print: the pizzas go to the new table.
    const changed = await ok<Tab>(
      await waiter.post(`/api/v1/admin/tabs/${takeaway.tabId}/move`, {
        data: { mode: "TABLE", tableId: table("7").id },
        headers: json,
      }),
    );
    expect(changed).toMatchObject({ kind: "TABLE", label: "Sala 1 · Tavolo 7", covers: 2 });
    await expect.poll(atBar, { timeout: 20_000 }).toContain("SPOSTATO");
    await expect.poll(atPizzeria, { timeout: 20_000 }).toContain("SPOSTATO");
    expect(atPizzeria().slice(atPizzeria().lastIndexOf("SPOSTATO"))).toContain("Servire al tavolo.");

    // ---- Table 4: antipasti and drinks only stay at the bancone; with a pizza they reach the pizzeria.
    const starters = await send({
      mode: "TABLE",
      tableId: table("4").id,
      covers: 2,
      // A name to remember the table by.
      customerName: "Rossi",
      lines: [
        { productId: bruschette.id, quantity: 2 },
        { productId: coca.id, quantity: 2 },
      ],
    });
    expect(starters.printers).toBe(1);
    expect(starters.label).toBe("Sala 1 · Tavolo 4 · Rossi");
    // Drinks and antipasti only: the drinks are not "servito" (€1.80).
    expect(starters.totalCents).toBe(2 * bruschette.priceCents + 2 * 180 + 2 * menu.coverChargeCents);
    const withPizza = await send({
      mode: "TABLE",
      tableId: table("4").id,
      lines: [
        { productId: bruschette.id, quantity: 1 },
        { productId: margherita.id, quantity: 2 },
      ],
    });
    expect(withPizza.printers).toBe(2);
    await expect.poll(atPizzeria, { timeout: 20_000 }).toContain(`#${withPizza.number}`);
    expect(atPizzeria().slice(atPizzeria().lastIndexOf(`#${withPizza.number}`))).toContain(
      "Bruschette Classiche",
    );
    await expect.poll(atBar, { timeout: 20_000 }).toContain(`#${starters.number}`);
    expect(atPizzeria()).not.toContain(`#${starters.number}`);
    const tabId = starters.tabId;
    const detail = () => waiter.get(`/api/v1/admin/tabs/${tabId}`).then((r) => ok<Tab>(r));
    let t4 = await detail();
    // The first pizza arrived: the drinks already on the bill are "servito" now.
    expect(
      t4.orders!.find((o) => o.number === starters.number)!.items.find((i) => i.name === "Coca Cola")!
        .lineTotalCents,
    ).toBe(2 * coca.priceCents);
    const line = (order: 1 | 2, name: string) =>
      t4
        .orders!.find((o) => o.number === (order === 1 ? starters.number : withPizza.number))!
        .items.find((i) => i.name === name)!;

    // Someone pays their Coca Cola now: it stays on the bill, marked; the rest is still to collect.
    const cocaLine = line(1, "Coca Cola");
    t4 = await ok<Tab>(
      await waiter.post(`/api/v1/admin/tabs/${tabId}/payments`, {
        data: { method: "CASH", lines: [{ itemId: cocaLine.id, quantity: 1 }] },
        headers: json,
      }),
    );
    expect(t4.paidCents).toBe(coca.priceCents);
    expect(line(1, "Coca Cola").paidQuantity).toBe(1);
    // A paid line cannot be taken off.
    const paidOff = await waiter.post(`/api/v1/admin/tabs/${tabId}/remove`, {
      data: { lines: [{ itemId: cocaLine.id, quantity: 2 }] },
      headers: json,
    });
    expect(paidOff.status()).toBe(409);
    // Paid by mistake: undone.
    t4 = await ok<Tab>(
      await waiter.delete(`/api/v1/admin/tabs/${tabId}/payments/${t4.payments![0]!.id}`, { headers: json }),
    );
    expect(t4.paidCents).toBe(0);
    expect(line(1, "Coca Cola").paidQuantity).toBe(0);

    // "Pago io per uno": a Coca Cola and one coperto of the two. No more coperti than are left, and
    // the table cannot go below the coperti paid; undone, they are to pay again.
    t4 = await ok<Tab>(
      await waiter.post(`/api/v1/admin/tabs/${tabId}/payments`, {
        data: { method: "CARD", lines: [{ itemId: cocaLine.id, quantity: 1 }], covers: 1 },
        headers: json,
      }),
    );
    expect(t4.paidCovers).toBe(1);
    expect(t4.paidCents).toBe(coca.priceCents + menu.coverChargeCents);
    expect(t4.payments!.at(-1)!.lines).toEqual([
      { name: "Coca Cola", quantity: 1 },
      { name: "Coperto", quantity: 1 },
    ]);
    const tooMany = await waiter.post(`/api/v1/admin/tabs/${tabId}/payments`, {
      data: { method: "CASH", lines: [], covers: 2 },
      headers: json,
    });
    expect(tooMany.status()).toBe(409);
    const nothing = await waiter.post(`/api/v1/admin/tabs/${tabId}/payments`, {
      data: { method: "CASH", lines: [] },
      headers: json,
    });
    expect(nothing.status()).toBe(422);
    const fewer = await waiter.post(`/api/v1/admin/tabs/${tabId}/covers`, {
      data: { covers: 0 },
      headers: json,
    });
    expect(fewer.status()).toBe(422);
    t4 = await ok<Tab>(
      await waiter.post(`/api/v1/admin/tabs/${tabId}/payments`, {
        data: { method: "CASH", lines: [], covers: 1 },
        headers: json,
      }),
    );
    expect(t4.paidCovers).toBe(2);
    expect(t4.paidCents).toBe(coca.priceCents + 2 * menu.coverChargeCents);
    for (const p of [...t4.payments!].reverse())
      t4 = await ok<Tab>(
        await waiter.delete(`/api/v1/admin/tabs/${tabId}/payments/${p.id}`, { headers: json }),
      );
    expect(t4.paidCovers).toBe(0);
    expect(t4.paidCents).toBe(0);
    expect(line(1, "Coca Cola").paidQuantity).toBe(0);

    // One margherita less. "Togli" prints nothing at all (the owner's choice).
    const before4 = t4.totalCents;
    t4 = await ok<Tab>(
      await waiter.post(`/api/v1/admin/tabs/${tabId}/remove`, {
        data: { lines: [{ itemId: line(2, "Margherita").id, quantity: 1 }] },
        headers: json,
      }),
    );
    expect(t4.totalCents).toBe(before4 - margherita.priceCents);
    expect(line(2, "Margherita").quantity).toBe(1);
    // The antipasti-and-drinks comanda goes as a whole: cancelled, and nothing prints either.
    t4 = await ok<Tab>(
      await waiter.post(`/api/v1/admin/tabs/${tabId}/remove`, {
        data: {
          lines: [
            { itemId: line(1, "Bruschette Classiche (6pz)").id, quantity: 2 },
            { itemId: line(1, "Coca Cola").id, quantity: 2 },
          ],
        },
        headers: json,
      }),
    );
    expect(t4.orders!.find((o) => o.number === starters.number)!.cancelled).toBe(true);
    expect(t4.comande).toBe(1);
    // The coperto moved to the comanda left.
    expect(t4.orders!.find((o) => o.number === withPizza.number)!.serviceFeeCents).toBe(
      2 * menu.coverChargeCents,
    );
    for (const orderId of [withPizza.orderId, starters.orderId]) {
      const { jobs } = await ok<{ jobs: { kind: string }[] }>(
        await request.get(`/api/v1/admin/orders/${orderId}/print`),
      );
      expect(jobs.map((j) => j.kind)).not.toContain("ITEMS_REMOVED");
      expect(jobs.map((j) => j.kind)).not.toContain("ORDER_CANCELLED");
    }
    for (const text of [atBar(), atPizzeria()]) {
      expect(text).not.toContain("TOLTO");
      expect(text).not.toContain("ORDINE ANNULLATO");
    }

    // "Ristampa" from the bill: how it printed (once the printers are done), then again at the
    // pizzeria only.
    await expect
      .poll(
        async () =>
          (
            await ok<{ orders: { orderId: string; status: string }[] }>(
              await waiter.get(`/api/v1/admin/tabs/${tabId}/print`),
            )
          ).orders,
        { timeout: 20_000 },
      )
      .toEqual([{ orderId: withPizza.orderId, status: "PRINTED" }]);
    const reprinted = await ok<{ comande: number; printers: number }>(
      await waiter.post(`/api/v1/admin/tabs/${tabId}/print`, {
        data: { orderIds: [withPizza.orderId], printerId: pizzaPrinter.id },
        headers: json,
      }),
    );
    expect(reprinted).toEqual({ comande: 1, printers: 1 });
    await expect.poll(atPizzeria, { timeout: 20_000 }).toContain("RISTAMPA");

    // Paid in part by card, the rest in cash when closing: the bill adds up.
    t4 = await ok<Tab>(
      await waiter.post(`/api/v1/admin/tabs/${tabId}/payments`, {
        data: { method: "CARD", lines: [{ itemId: line(2, "Margherita").id, quantity: 1 }] },
        headers: json,
      }),
    );
    const closed4 = await ok<Tab>(
      await waiter.post(`/api/v1/admin/tabs/${tabId}/close`, { data: { method: "CASH" }, headers: json }),
    );
    expect(closed4.paidCardCents).toBe(margherita.priceCents);
    expect(closed4.paidCashCents).toBe(t4.totalCents - margherita.priceCents);

    // ---- Table 3: a familiare half margherita half napoli, and a napoli "come antipasto".
    const family = await send({
      mode: "TABLE",
      tableId: table("3").id,
      lines: [
        { productId: margherita.id, half: napoli.id, family: true, quantity: 1 },
        { productId: napoli.id, asStarter: true, quantity: 1 },
      ],
    });
    // Familiare: both halves + €2; the napoli at its price.
    expect(family.totalCents).toBe(margherita.priceCents + napoli.priceCents + 200 + napoli.priceCents);
    await expect.poll(atPizzeria, { timeout: 20_000 }).toContain(`#${family.number}`);
    const familyTicket = atPizzeria().slice(atPizzeria().lastIndexOf(`#${family.number}`));
    // "FAMILIARE ->" and the halves one under the other, not "Margherita / Napoli · Familiare".
    for (const part of ["FAMILIARE ->", "1/2 Margherita", "1/2 Napoli", "ANTIPASTI", "PIZZE"])
      expect(familyTicket).toContain(part);
    expect(familyTicket).not.toContain("Margherita / Napoli");
    expect(familyTicket).not.toContain("Familiare");
    // The napoli asked as a starter comes first, with the antipasti.
    expect(familyTicket.indexOf("ANTIPASTI")).toBeLessThan(familyTicket.indexOf("PIZZE"));
    await ok(
      await waiter.post(`/api/v1/admin/tabs/${family.tabId}/close`, {
        data: { method: "CASH" },
        headers: json,
      }),
    );

    // ---- Table 6, "Cambia": a margherita that becomes a napoli, then a napoli that becomes bruschette.
    const six = await send({
      mode: "TABLE",
      tableId: table("6").id,
      lines: [
        { productId: margherita.id, quantity: 1 },
        { productId: coca.id, quantity: 1 },
      ],
    });
    await expect.poll(atPizzeria, { timeout: 20_000 }).toContain(`#${six.number}`);
    await expect.poll(atBar, { timeout: 20_000 }).toContain(`#${six.number}`);
    const t6 = () => waiter.get(`/api/v1/admin/tabs/${six.tabId}`).then((r) => ok<Tab>(r));
    const item = (t: Tab, number: string, name: string) =>
      t.orders!.find((o) => o.number === number)!.items.find((i) => i.name === name)!;
    const margheritaLine = item(await t6(), six.number, "Margherita").id;
    const toNapoli = await send({
      mode: "TABLE",
      tabId: six.tabId,
      lines: [{ productId: napoli.id, quantity: 1 }],
      replaces: [{ itemId: margheritaLine, quantity: 1 }],
    });
    // Both stations made the margherita: each gets the whole corrected order, what not to make
    // first, the napoli marked "NUOVO".
    for (const at of [atPizzeria, atBar]) {
      await expect.poll(at, { timeout: 20_000 }).toContain(`#${toNapoli.number}`);
      const ticket = at().slice(at().lastIndexOf(`#${toNapoli.number}`));
      for (const part of ["CAMBIO", "NON FARE", "Margherita", "ORDINE CORRETTO", "Napoli", "NUOVO"])
        expect(ticket).toContain(part);
      expect(ticket).toContain(`al posto della comanda #${six.number}`);
      expect(ticket.indexOf("Margherita")).toBeLessThan(ticket.indexOf("ORDINE CORRETTO"));
      expect(ticket.indexOf("Napoli")).toBeGreaterThan(ticket.indexOf("ORDINE CORRETTO"));
    }
    // The bancone has the coca of the first comanda too, and the total of the corrected order.
    const corrected = (text: string) => {
      const ticket = text.slice(text.lastIndexOf(`#${toNapoli.number}`));
      return ticket.slice(ticket.indexOf("ORDINE CORRETTO"));
    };
    expect(corrected(atBar())).toContain("Coca Cola");
    expect(corrected(atBar())).toContain("TOTALE ORDINE CORRETTO");
    expect(corrected(atPizzeria())).not.toContain("Coca Cola");
    let bill6 = await t6();
    expect(bill6.comande).toBe(2);
    expect(bill6.orders!.find((o) => o.number === six.number)!.items.map((i) => i.name)).toEqual([
      "Coca Cola",
    ]);
    expect(bill6.orders!.find((o) => o.number === toNapoli.number)).toMatchObject({
      replaced: "1× Margherita",
    });
    // A pizza still on the bill: the coca stays "servito".
    expect(item(bill6, six.number, "Coca Cola").lineTotalCents).toBe(coca.priceCents);
    // A changed line cannot be changed again: it is gone.
    const gone = await waiter.post("/api/v1/admin/orders", {
      data: {
        idempotencyKey: `cmd_${crypto.randomUUID()}`,
        mode: "TABLE",
        tabId: six.tabId,
        lines: [{ productId: napoli.id, quantity: 1 }],
        replaces: [{ itemId: margheritaLine, quantity: 1 }],
      },
      headers: json,
    });
    expect(gone.status()).toBe(409);

    // The napoli becomes bruschette: the pizzeria is left with nothing to make (antipasti go there
    // only with pizzas), so it gets "TOLTO"; the bancone gets the corrected order. The napoli's
    // comanda is left empty: cancelled, without "ORDINE ANNULLATO".
    const removedAtPizzeria = atPizzeria().split("TOLTO").length;
    const toStarters = await send({
      mode: "TABLE",
      tabId: six.tabId,
      lines: [{ productId: bruschette.id, quantity: 1 }],
      replaces: [{ itemId: item(bill6, toNapoli.number, "Napoli").id, quantity: 1 }],
    });
    await expect
      .poll(() => atPizzeria().split("TOLTO").length, { timeout: 20_000 })
      .toBe(removedAtPizzeria + 1);
    const pizzeriaTolto = atPizzeria().slice(atPizzeria().lastIndexOf("TOLTO"));
    expect(pizzeriaTolto).toContain(`#${toNapoli.number}`);
    expect(pizzeriaTolto).toContain("Napoli");
    expect(atPizzeria()).not.toContain(`#${toStarters.number}`);
    await expect.poll(atBar, { timeout: 20_000 }).toContain(`#${toStarters.number}`);
    const barChange = atBar().slice(atBar().lastIndexOf(`#${toStarters.number}`));
    for (const part of ["NON FARE", "Napoli", "ORDINE CORRETTO", "Bruschette Classiche"])
      expect(barChange).toContain(part);
    bill6 = await t6();
    expect(bill6.orders!.find((o) => o.number === toNapoli.number)!.cancelled).toBe(true);
    expect(bill6.comande).toBe(2);
    expect(atBar()).not.toContain("ORDINE ANNULLATO");
    // No pizza left: the coca costs "non servito" again.
    expect(item(bill6, six.number, "Coca Cola").lineTotalCents).toBe(
      coca.takeawayPriceCents ?? coca.priceCents,
    );
    await ok(
      await waiter.post(`/api/v1/admin/tabs/${six.tabId}/close`, { data: { method: "CASH" }, headers: json }),
    );

    // ---- One more guest at table 8; then the bills are paid.
    const four = await ok<Tab>(
      await waiter.post(`/api/v1/admin/tabs/${first.tabId}/covers`, { data: { covers: 4 }, headers: json }),
    );
    expect(four.covers).toBe(4);
    expect(four.totalCents).toBe(tab8.totalCents + menu.coverChargeCents);
    const split = await ok<Tab>(
      await waiter.post(`/api/v1/admin/tabs/${first.tabId}/close`, {
        data: { method: "SPLIT", cashCents: 1000 },
        headers: json,
      }),
    );
    expect(split).toMatchObject({ paidCashCents: 1000, paidCardCents: four.totalCents - 1000 });
    expect(split.closedAt).toBeTruthy();
    // Closed by mistake: reopened, then paid in cash.
    await ok(await waiter.post(`/api/v1/admin/tabs/${first.tabId}/reopen`, { headers: json }));
    const cash = await ok<Tab>(
      await waiter.post(`/api/v1/admin/tabs/${first.tabId}/close`, {
        data: { method: "CASH" },
        headers: json,
      }),
    );
    expect(cash).toMatchObject({ paidCashCents: four.totalCents, paidCardCents: 0 });
    const card = await ok<Tab>(
      await waiter.post(`/api/v1/admin/tabs/${takeaway.tabId}/close`, {
        data: { method: "CARD" },
        headers: json,
      }),
    );
    expect(card).toMatchObject({ paidCashCents: 0, paidCardCents: moved.totalCents });
    const after = await ok<{ tabs: Tab[] }>(await waiter.get("/api/v1/admin/tabs"));
    expect(after.tabs.map((t) => t.id)).not.toContain(first.tabId);

    // ---- End of the day: only admins; the report counts everything and prints at the bancone.
    expect((await waiter.get("/api/v1/admin/day-close")).status()).toBe(403);
    const screen = await ok<{
      current: {
        comande: number;
        sections: { name: string; quantity: number; products: { name: string; quantity: number }[] }[];
        payments: { cashCents: number; cardCents: number; totalCents: number };
        stillOpen: { count: number };
      };
    }>(await request.get("/api/v1/admin/day-close"));
    const pizzeSection = screen.current.sections.find((s) => s.name === "PIZZE");
    expect(pizzeSection?.products.find((p) => p.name === "Margherita")?.quantity).toBeGreaterThanOrEqual(3);
    expect(screen.current.sections.find((s) => s.name === "BIRRE")).toBeTruthy();
    expect(screen.current.payments.cardCents).toBeGreaterThanOrEqual(moved.totalCents);
    expect(screen.current.comande).toBeGreaterThanOrEqual(5);

    // A bill still open blocks the closure until it is confirmed.
    const late = await send({
      mode: "TABLE",
      tableId: table("10").id,
      lines: [{ productId: coca.id, quantity: 1 }],
    });
    const blocked = await request.post("/api/v1/admin/day-close", { data: {}, headers: json });
    expect(blocked.status()).toBe(409);
    expect(
      ((await blocked.json()) as { error: { fieldErrors?: Record<string, string[]> } }).error.fieldErrors
        ?.force,
    ).toBeTruthy();
    const closed = await ok<{
      close: { id: string; number: number; report: { stillOpen: { labels: string[] } } };
      printers: number;
    }>(await request.post("/api/v1/admin/day-close", { data: { force: true }, headers: json }));
    // Not printed unless asked.
    expect(closed.printers).toBe(0);
    expect(closed.close.report.stillOpen.labels).toContain("Sala 1 · Tavolo 10");
    // Nothing new since: nothing to close.
    expect(
      (await request.post("/api/v1/admin/day-close", { data: { force: true }, headers: json })).status(),
    ).toBe(409);
    const history = await ok<{ history: { id: string }[]; current: { comande: number } }>(
      await request.get("/api/v1/admin/day-close"),
    );
    expect(history.history[0]!.id).toBe(closed.close.id);
    expect(history.current.comande).toBe(0);
    // Printed afterwards from the list: the original at the bancone, then a copy.
    expect(atBar()).not.toContain("CHIUSURA DI GIORNATA");
    await ok(await request.post(`/api/v1/admin/day-close/${closed.close.id}/print`, { headers: json }));
    await expect.poll(atBar, { timeout: 20_000 }).toContain("CHIUSURA DI GIORNATA");
    expect(atBar()).toContain(`Chiusura n. ${closed.close.number}`);
    expect(atBar()).not.toContain("* COPIA *");
    expect(atPizzeria()).not.toContain("CHIUSURA DI GIORNATA");
    await ok(await request.post(`/api/v1/admin/day-close/${closed.close.id}/print`, { headers: json }));
    await expect.poll(atBar, { timeout: 20_000 }).toContain("* COPIA *");

    await ok(
      await waiter.post(`/api/v1/admin/tabs/${late.tabId}/close`, {
        data: { method: "CASH" },
        headers: json,
      }),
    );
    await waiter.dispose();
  });
});
