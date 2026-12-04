import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { APIRequestContext } from "@playwright/test";
import { startFakePrinter, type FakePrinter } from "../../test/fake-printer";
import { admin, DISHES, expect, ORIGIN, signInApi, test } from "../helpers";

/**
 * Restaurant printing end to end: the real local print service (public/stampa/lepalme-stampa.mjs)
 * talks to this server and prints on a fake Epson TM-T20III on the network.
 */

const json = { "Content-Type": "application/json", Origin: ORIGIN };
const SCRIPT = path.resolve(__dirname, "../../public/stampa/lepalme-stampa.mjs");

async function ok<T>(res: Awaited<ReturnType<APIRequestContext["get"]>>): Promise<T> {
  expect(res.ok(), `${res.url()} → ${res.status()} ${await res.text()}`).toBeTruthy();
  return (await res.json()) as T;
}

async function pickupOrder(request: APIRequestContext, kitchenNotes: string | null) {
  const { products } = await ok<{
    products: Record<string, { id: string; name: string; priceCents: number }>;
  }>(await request.get("/api/v1/catalog"));
  const ravioli = Object.values(products).find((p) => p.name === DISHES.ravioli)!;
  const lines = [
    {
      lineId: crypto.randomUUID(),
      productId: ravioli.id,
      variantId: null,
      quantity: 2,
      modifiers: [],
      notes: "senza cipolla",
      expectedUnitPriceCents: ravioli.priceCents,
    },
  ];
  const quote = await ok<{ totals: { totalCents: number; discountCents: number } }>(
    await request.post("/api/v1/cart/quote", {
      data: { lines, fulfillmentType: "PICKUP", scheduledFor: null },
      headers: json,
    }),
  );
  const idempotencyKey = crypto.randomUUID();
  return ok<{ orderId: string; number: string }>(
    await request.post("/api/v1/checkout/orders", {
      data: {
        idempotencyKey,
        lines,
        fulfillmentType: "PICKUP",
        customer: { name: "Stampa E2E", email: null, phone: "+393331234567" },
        paymentMethod: "CASH_ON_DELIVERY",
        kitchenNotes,
        expectedTotalCents: quote.totals.totalCents,
        expectedDiscountCents: quote.totals.discountCents,
      },
      headers: { ...json, "Idempotency-Key": idempotencyKey },
    }),
  );
}

// Orders were placed through the customer checkout, now removed: this suite comes back once the
// staff "Nuova comanda" endpoint exists and creates the orders instead.
test.describe.fixme("Stampa delle comande", () => {
  let fake: FakePrinter;
  let agent: ChildProcess | null = null;
  let dir: string;
  let ids: { agentId: string; printerId: string } | null = null;

  test.afterAll(async ({ request }) => {
    agent?.kill();
    await fake?.close();
    if (ids) {
      await signInApi(request, admin());
      await request.delete(`/api/v1/admin/printing/printers/${ids.printerId}`, { headers: json });
      await request.delete(`/api/v1/admin/printing/agents/${ids.agentId}`, { headers: json });
    }
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  test("ordine accettato → comanda stampata, senza doppioni, anche dopo carta finita", async ({
    request,
  }) => {
    test.setTimeout(180_000);
    fake = await startFakePrinter();
    await signInApi(request, admin());

    const created = await ok<{ token: string; agent: { id: string } }>(
      await request.post("/api/v1/admin/printing/agents", { data: { name: "E2E computer" }, headers: json }),
    );
    expect(created.token).toMatch(/^dps_/);
    const printer = await ok<{ id: string }>(
      await request.post("/api/v1/admin/printing/printers", {
        data: {
          name: "Cucina E2E",
          role: "KITCHEN",
          model: "epson-tm-t20iii",
          agentId: created.agent.id,
          transport: "tcp",
          host: "127.0.0.1",
          port: fake.port,
        },
        headers: json,
      }),
    );
    ids = { agentId: created.agent.id, printerId: printer.id };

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
        scanPorts: [fake.port],
      }),
    );
    agent = spawn(process.execPath, [SCRIPT, "servizio"], {
      env: { ...process.env, LEPALME_STAMPA_DIR: dir },
      stdio: "ignore",
    });
    const printed = () => fake.printed().toString("latin1");

    await expect
      .poll(async () => {
        const o = await ok<{
          agents: { id: string; state: string }[];
          printers: { id: string; status: string }[];
        }>(await request.get("/api/v1/admin/printing"));
        const a = o.agents.find((x) => x.id === created.agent.id);
        const p = o.printers.find((x) => x.id === printer.id);
        return `${a?.state}/${p?.status}`;
      })
      .toBe("online/ONLINE");

    // Right after installation the computer finds the printers on the network by itself.
    await expect
      .poll(async () => {
        const o = await ok<{ agents: { id: string; discovered: { host: string; port: number }[] }[] }>(
          await request.get("/api/v1/admin/printing"),
        );
        return o.agents.find((a) => a.id === created.agent.id)?.discovered.map((d) => `${d.host}:${d.port}`);
      })
      .toContain(`127.0.0.1:${fake.port}`);

    await ok(await request.post(`/api/v1/admin/printing/printers/${printer.id}/test`, { headers: json }));
    await expect.poll(printed).toContain("STAMPA DI PROVA");

    // Accepting the order prints its ticket at once.
    const order = await pickupOrder(request, "Allergia alle arachidi");
    await ok(
      await request.post(`/api/v1/admin/orders/${order.orderId}/commands`, {
        data: { command: "CONFIRM", prepMinutes: 20 },
        headers: json,
      }),
    );
    await expect.poll(printed, { timeout: 15_000 }).toContain(`#${order.number}`);
    const ticket = printed();
    for (const part of [
      "CUCINA E2E",
      "RITIRO",
      "Stampa E2E",
      "Tel. +39 333 123 4567",
      "! senza cipolla",
      "Allergia alle arachidi",
      "CONTANTI",
    ])
      expect(ticket).toContain(part);
    await expect
      .poll(async () => {
        const { jobs } = await ok<{ jobs: { printerId: string; status: string; confirmed: boolean }[] }>(
          await request.get(`/api/v1/admin/orders/${order.orderId}/print`),
        );
        return jobs
          .filter((j) => j.printerId === printer.id)
          .map((j) => `${j.status}:${j.confirmed}`)
          .join(",");
      })
      .toBe("PRINTED:true");

    // Out of paper: nothing is sent, the kitchen is told, the ticket comes out once paper is back.
    fake.setStatus({ s1: 0x1a, s2: 0x32, s3: 0x12, s4: 0x72 });
    const second = await pickupOrder(request, null);
    await ok(
      await request.post(`/api/v1/admin/orders/${second.orderId}/commands`, {
        data: { command: "CONFIRM", prepMinutes: 20 },
        headers: json,
      }),
    );
    await expect
      .poll(async () => {
        const board = await ok<{ printAlerts: { printerId: string; message: string }[] }>(
          await request.get("/api/v1/admin/kitchen"),
        );
        return board.printAlerts
          .filter((a) => a.printerId === printer.id)
          .map((a) => a.message)
          .join(" | ");
      })
      .toContain("Carta finita");
    expect(printed()).not.toContain(`#${second.number}`);
    fake.setStatus({ s1: 0x12, s2: 0x12, s3: 0x12, s4: 0x12 });
    await expect.poll(printed, { timeout: 30_000 }).toContain(`#${second.number}`);

    // Reprint on request; cancellation tells the kitchen.
    await ok(
      await request.post(`/api/v1/admin/orders/${order.orderId}/print`, {
        data: { printerId: null },
        headers: json,
      }),
    );
    await expect.poll(printed).toContain("*** RISTAMPA ***");
    await ok(
      await request.post(`/api/v1/admin/orders/${order.orderId}/commands`, {
        data: { command: "CANCEL", reason: "Prova di annullamento" },
        headers: json,
      }),
    );
    await expect.poll(printed).toContain("ORDINE ANNULLATO");

    // Each order printed automatically exactly once.
    const copies = (n: string) => printed().split(`#${n}`).length - 1;
    expect(copies(second.number)).toBe(1);
    // First order: ticket + reprint + cancellation.
    expect(copies(order.number)).toBe(3);
  });
});
