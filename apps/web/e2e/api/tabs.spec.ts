import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { request as playwrightRequest, type APIRequestContext } from "@playwright/test";
import { startFakePrinter, type FakePrinter } from "../../test/fake-printer";
import { admin, deviceHeaders, expect, ORIGIN, signInApi, staff, test } from "../helpers";

/**
 * Open tables and takeaways ("conti") and the end of the day, end to end with the real print
 * service and two fake printers: the bancone (whole comanda, prices) and the pizzeria (antipasti
 * and pizzas).
 *  - a table keeps its bill: every addition prints, marked "AGGIUNTA";
 *  - a takeaway prints its first comanda; an addition prints only with something to prepare;
 *  - a takeaway that sits down moves to a table (nothing prints, on hold), a change of table prints
 *    "SPOSTATO" at the stations;
 *  - bills are paid cash, card or both; the "chiusura" reports and prints the day at the bancone.
 */

const json = { "Content-Type": "application/json", Origin: ORIGIN };
const SCRIPT = path.resolve(__dirname, "../../public/stampa/lepalme-stampa.mjs");
const FOOD = [
  "Stuzzicheria fredda",
  "Stuzzicheria calda",
  "Pizze classiche",
  "Pizze speciali",
  "Pizze con bufala",
];

type Res = Awaited<ReturnType<APIRequestContext["get"]>>;
async function ok<T>(res: Res): Promise<T> {
  expect(res.ok(), `${res.url()} → ${res.status()} ${await res.text()}`).toBeTruthy();
  return (await res.json()) as T;
}

interface Menu {
  categories: { id: string; name: string; products: { id: string; name: string; priceCents: number }[] }[];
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
  paidCashCents?: number | null;
  paidCardCents?: number | null;
  closedAt?: string | null;
  orders?: { number: string; sequence: number; serviceFeeCents: number; totalCents: number }[];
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
    const food = menu.categories.filter((c) => FOOD.includes(c.name)).map((c) => c.id);
    expect(food.length).toBe(FOOD.length);
    const find = (name: string) => {
      const p = menu.categories.flatMap((c) => c.products).find((x) => x.name === name);
      expect(p, `${name} nel menu`).toBeTruthy();
      return p!;
    };
    const margherita = find("Margherita");
    const napoli = find("Napoli");
    const moretti = find("Moretti 66cl");
    const coca = find("Coca Cola");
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
    const printer = (name: string, port: number, categoryIds: string[], showPrices: boolean) =>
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
          },
          headers: json,
        })
        .then((r) => ok<{ id: string }>(r));
    const barPrinter = await printer("Bancone", bar.port, [], true);
    const pizzaPrinter = await printer("Pizzeria", pizzeria.port, food, false);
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
    const pizze = screen.current.sections.find((s) => s.name === "PIZZE");
    expect(pizze?.products.find((p) => p.name === "Margherita")?.quantity).toBeGreaterThanOrEqual(3);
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
    expect(closed.printers).toBe(1);
    expect(closed.close.report.stillOpen.labels).toContain("Sala 1 · Tavolo 10");
    await expect.poll(atBar, { timeout: 20_000 }).toContain("CHIUSURA DI GIORNATA");
    expect(atBar()).toContain(`Chiusura n. ${closed.close.number}`);
    expect(atPizzeria()).not.toContain("CHIUSURA DI GIORNATA");
    // Nothing new since: nothing to close.
    expect(
      (await request.post("/api/v1/admin/day-close", { data: { force: true }, headers: json })).status(),
    ).toBe(409);
    const history = await ok<{ history: { id: string }[]; current: { comande: number } }>(
      await request.get("/api/v1/admin/day-close"),
    );
    expect(history.history[0]!.id).toBe(closed.close.id);
    expect(history.current.comande).toBe(0);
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
