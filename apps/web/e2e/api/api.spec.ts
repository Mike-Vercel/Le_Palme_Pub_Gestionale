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
    // Comande are taken by the staff only.
    expect(
      (await request.post("/api/v1/admin/orders", { data: {}, headers: { Origin: ORIGIN } })).status(),
    ).toBe(401);
    expect((await request.get("/api/v1/admin/orders/menu")).status()).toBe(401);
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
    // A comanda needs a table (or a customer name for takeaway) and at least one dish.
    const empty = await kitchen.post("/api/v1/admin/orders", {
      data: { idempotencyKey: `e2e-${Date.now()}`, mode: "TABLE", lines: [] },
      headers: { Origin: ORIGIN },
    });
    expect(empty.status()).toBe(422);
    const errors = ((await empty.json()) as { error: { fieldErrors?: Record<string, string[]> } }).error
      .fieldErrors;
    expect(Object.keys(errors ?? {})).toEqual(expect.arrayContaining(["tableId", "lines"]));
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

  test("account del team: password temporanea da cambiare al primo accesso", async () => {
    interface Created {
      staff: { id: string; email: string; mustChangePassword: boolean }[];
      email: string;
      temporaryPassword: string;
    }
    const write = { headers: { Origin: ORIGIN } };
    const owner = await playwrightRequest.newContext({ baseURL: ORIGIN, extraHTTPHeaders: deviceHeaders() });
    await signInApi(owner, admin());
    const email = `cameriere-${Date.now()}@example.com`;
    const created = await owner.post("/api/v1/admin/staff", {
      ...write,
      data: { name: "Cameriere Prova", email, role: "STAFF" },
    });
    expect(created.ok()).toBeTruthy();
    const first = (await created.json()) as Created;
    expect(first.temporaryPassword).toMatch(/^palme-[a-z2-9]{4}-[a-z2-9]{4}$/);
    const member = first.staff.find((m) => m.email === email)!;
    expect(member.mustChangePassword).toBe(true);
    // The same e-mail twice is refused.
    expect(
      (
        await owner.post("/api/v1/admin/staff", { ...write, data: { name: "Altro", email, role: "STAFF" } })
      ).status(),
    ).toBe(409);

    // With the temporary password only the "choose your password" step is open.
    const waiter = await playwrightRequest.newContext({ baseURL: ORIGIN, extraHTTPHeaders: deviceHeaders() });
    await signInApi(waiter, { email, password: first.temporaryPassword });
    expect((await waiter.get("/api/v1/admin/kitchen")).status()).toBe(403);
    // The pages send to "choose your password" (a redirect header, or in the streamed page).
    const page = await waiter.get("/admin/comanda", { maxRedirects: 0 });
    expect(`${page.headers()["location"] ?? ""} ${await page.text()}`).toContain("/cambia-password");
    const wrong = await waiter.post("/api/v1/me/password", {
      ...write,
      data: { currentPassword: "non-questa-password", newPassword: "Nuova-password-123" },
    });
    expect(wrong.status()).toBe(422);
    const same = await waiter.post("/api/v1/me/password", {
      ...write,
      data: { currentPassword: first.temporaryPassword, newPassword: first.temporaryPassword },
    });
    expect(same.status()).toBe(422);
    const changed = await waiter.post("/api/v1/me/password", {
      ...write,
      data: { currentPassword: first.temporaryPassword, newPassword: "Nuova-password-123" },
    });
    expect(changed.ok()).toBeTruthy();
    // The same session goes on, now with the whole gestionale.
    expect((await waiter.get("/api/v1/admin/kitchen")).ok()).toBeTruthy();
    const old = await playwrightRequest.newContext({ baseURL: ORIGIN, extraHTTPHeaders: deviceHeaders() });
    expect(
      (
        await old.post("/api/auth/sign-in/email", {
          ...write,
          data: { email, password: first.temporaryPassword },
        })
      ).ok(),
    ).toBeFalsy();
    await old.dispose();

    // Forgotten password: the owner gives a new temporary one, the waiter is signed out.
    const reset = await owner.post(`/api/v1/admin/staff/${member.id}/password`, { ...write, data: {} });
    expect(reset.ok()).toBeTruthy();
    const second = (await reset.json()) as Created;
    expect(second.temporaryPassword).not.toBe(first.temporaryPassword);
    expect(second.staff.find((m) => m.id === member.id)!.mustChangePassword).toBe(true);
    expect((await waiter.get("/api/v1/admin/kitchen")).status()).toBe(401);
    await signInApi(waiter, { email, password: second.temporaryPassword });
    expect((await waiter.get("/api/v1/admin/kitchen")).status()).toBe(403);
    // Only the owners manage the team.
    expect((await waiter.post("/api/v1/admin/staff", { ...write, data: {} })).status()).toBe(403);
    await waiter.dispose();
    await owner.dispose();
  });

  test("aggiungi al menu dalla comanda: subito ordinabile, niente doppioni", async () => {
    const waiter = await playwrightRequest.newContext({ baseURL: ORIGIN, extraHTTPHeaders: deviceHeaders() });
    await signInApi(waiter, staff());
    const headers = { "Content-Type": "application/json", Origin: ORIGIN };
    type Menu = {
      categories: {
        id: string;
        name: string;
        products: { id: string; name: string; priceCents: number; options: { name: string }[] }[];
      }[];
    };
    const menu = (await (await waiter.get("/api/v1/admin/orders/menu")).json()) as Menu;
    const aperitivi = menu.categories.find((c) => c.name === "Aperitivi")!;
    const name = `Martini Spritz E2E ${crypto.randomUUID().slice(0, 6)}`;
    const res = await waiter.post("/api/v1/admin/orders/menu", {
      data: { name, priceCents: 650, categoryId: aperitivi.id },
      headers,
    });
    expect(res.status(), await res.text()).toBe(201);
    const added = (await res.json()) as {
      categoryId: string;
      product: Menu["categories"][number]["products"][number];
    };
    expect(added.categoryId).toBe(aperitivi.id);
    expect(added.product).toMatchObject({ name, priceCents: 650 });
    // Like the other aperitivi, it takes the bar additions.
    expect(added.product.options.map((g) => g.name)).toEqual(
      aperitivi.products[0]!.options.filter((g) => g.name === "Aggiunte").map((g) => g.name),
    );
    const after = (await (await waiter.get("/api/v1/admin/orders/menu")).json()) as Menu;
    expect(after.categories.find((c) => c.id === aperitivi.id)!.products.at(-1)!.name).toBe(name);
    // Same name again (any case): refused.
    const twin = await waiter.post("/api/v1/admin/orders/menu", {
      data: { name: name.toUpperCase(), priceCents: 700, categoryId: aperitivi.id },
      headers,
    });
    expect(twin.status()).toBe(409);
    await waiter.dispose();

    const owner = await playwrightRequest.newContext({ baseURL: ORIGIN, extraHTTPHeaders: deviceHeaders() });
    await signInApi(owner, admin());
    // As many formats as the bar has (an amaro in 30 brands): no limit.
    const brands = Array.from({ length: 30 }, (_, i) => ({
      name: `Amaro ${i + 1}`,
      priceCents: 300,
      isDefault: i === 0,
    }));
    const saved = await owner.put(`/api/v1/admin/products/${added.product.id}`, {
      data: { categoryId: aperitivi.id, name, priceCents: 300, variants: brands },
      headers,
    });
    expect(saved.status(), await saved.text()).toBe(200);
    // A message nobody wrote by hand is in Italian all the same.
    const wrong = await owner.put(`/api/v1/admin/products/${added.product.id}`, {
      data: { categoryId: aperitivi.id, name, priceCents: -5 },
      headers,
    });
    expect(wrong.status()).toBe(422);
    expect(JSON.stringify(await wrong.json())).not.toMatch(/Too (big|small)|expected/i);
    expect((await owner.delete(`/api/v1/admin/products/${added.product.id}`, { headers })).ok()).toBeTruthy();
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
