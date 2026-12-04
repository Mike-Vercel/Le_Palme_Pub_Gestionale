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
