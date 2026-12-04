import { request as playwrightRequest } from "@playwright/test";
import { admin, deviceHeaders, expect, ORIGIN, signInApi, staff, test } from "../helpers";

test.describe("API v1 (gestionale solo staff)", () => {
  test("anonimi fuori, nessuna registrazione, nessuna API per i clienti", async ({ request }) => {
    expect((await request.get("/api/v1/admin/kitchen")).status()).toBe(401);
    // Accounts are created from Team only: signing up is refused.
    const signUp = await request.post("/api/auth/sign-up/email", {
      data: { name: "Sconosciuto", email: `x-${Date.now()}@example.com`, password: "Password-sicura-123" },
      headers: { Origin: ORIGIN },
    });
    expect(signUp.ok()).toBeFalsy();
    // The customer site is gone: no public checkout that could print comande in the pub.
    for (const path of ["/api/v1/checkout/orders", "/api/v1/cart/quote"]) {
      expect((await request.post(path, { data: {}, headers: { Origin: ORIGIN } })).status()).toBe(404);
    }
    expect((await request.get("/api/v1/catalog")).status()).toBe(404);
  });

  test("permessi per ruolo e protezione CSRF", async () => {
    const kitchen = await playwrightRequest.newContext({
      baseURL: ORIGIN,
      extraHTTPHeaders: deviceHeaders(),
    });
    await signInApi(kitchen, staff());
    expect((await kitchen.get("/api/v1/admin/kitchen")).ok()).toBeTruthy();
    // Staff cannot change settings: that is an admin permission.
    expect((await kitchen.get("/api/v1/admin/settings")).status()).toBe(403);
    await kitchen.dispose();

    const owner = await playwrightRequest.newContext({ baseURL: ORIGIN, extraHTTPHeaders: deviceHeaders() });
    await signInApi(owner, admin());
    expect((await owner.get("/api/v1/admin/settings")).ok()).toBeTruthy();
    // Cookie-authenticated writes from another site are refused.
    const csrf = await owner.post("/api/v1/admin/pause", {
      data: { paused: true },
      headers: { "Content-Type": "application/json", Origin: "https://evil.example" },
    });
    expect(csrf.status()).toBe(403);
    await owner.dispose();
  });

  test("sale e tavoli: il personale le legge, solo l'admin le cambia", async () => {
    interface Rooms {
      rooms: { id: string; name: string; tables: { id: string; label: string; seats: number | null }[] }[];
    }
    const waiter = await playwrightRequest.newContext({ baseURL: ORIGIN, extraHTTPHeaders: deviceHeaders() });
    await signInApi(waiter, staff());
    const list = await waiter.get("/api/v1/admin/rooms");
    expect(list.ok()).toBeTruthy();
    const { rooms } = (await list.json()) as Rooms;
    // Le Palme Pub's three rooms, ten tables each, numbered 1–10.
    expect(rooms.map((r) => r.name)).toEqual(["Sala 1", "Le Palme", "Ingresso"]);
    for (const r of rooms)
      expect(r.tables.map((t) => t.label)).toEqual(Array.from({ length: 10 }, (_, i) => `${i + 1}`));
    const write = { headers: { Origin: ORIGIN } };
    expect((await waiter.post("/api/v1/admin/rooms", { ...write, data: { name: "Dehors" } })).status()).toBe(
      403,
    );
    expect((await waiter.delete(`/api/v1/admin/tables/${rooms[0]!.tables[0]!.id}`, write)).status()).toBe(
      403,
    );
    await waiter.dispose();

    const owner = await playwrightRequest.newContext({ baseURL: ORIGIN, extraHTTPHeaders: deviceHeaders() });
    await signInApi(owner, admin());
    const created = await owner.post("/api/v1/admin/rooms", {
      ...write,
      data: { name: "Dehors", tables: 2 },
    });
    expect(created.status()).toBe(201);
    let dehors = ((await created.json()) as Rooms).rooms.at(-1)!;
    expect(dehors.name).toBe("Dehors");
    expect(dehors.tables.map((t) => t.label)).toEqual(["1", "2"]);
    // A new table takes the next number; names already used in the room (or by another room) are refused.
    const added = await owner.post(`/api/v1/admin/rooms/${dehors.id}/tables`, { ...write, data: {} });
    dehors = ((await added.json()) as Rooms).rooms.find((r) => r.id === dehors.id)!;
    expect(dehors.tables.map((t) => t.label)).toEqual(["1", "2", "3"]);
    const clash = await owner.patch(`/api/v1/admin/tables/${dehors.tables[2]!.id}`, {
      ...write,
      data: { label: "2", seats: 4, isActive: true },
    });
    expect(clash.status()).toBe(422);
    const renamed = await owner.patch(`/api/v1/admin/tables/${dehors.tables[2]!.id}`, {
      ...write,
      data: { label: "3 bis", seats: 4, isActive: false },
    });
    expect(renamed.ok()).toBeTruthy();
    expect(
      (
        await owner.patch(`/api/v1/admin/rooms/${dehors.id}`, { ...write, data: { name: "sala 1" } })
      ).status(),
    ).toBe(422);
    const removed = await owner.delete(`/api/v1/admin/rooms/${dehors.id}`, write);
    expect(((await removed.json()) as Rooms).rooms.map((r) => r.name)).toEqual([
      "Sala 1",
      "Le Palme",
      "Ingresso",
    ]);
    await owner.dispose();
  });

  test("webhook Stripe e cron non accettano chiamate non firmate", async ({ request }) => {
    const webhook = await request.post("/api/webhooks/stripe", {
      data: { type: "payment_intent.succeeded" },
      headers: { "Content-Type": "application/json" },
    });
    expect(webhook.ok()).toBeFalsy();
    expect((await request.get("/api/cron/operations")).status()).toBe(401);
    expect(
      (await request.get("/api/cron/daily", { headers: { Authorization: "Bearer sbagliato" } })).status(),
    ).toBe(401);
  });
});
