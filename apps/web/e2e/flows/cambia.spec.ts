import { expect, ORIGIN, signInUi, staff, test } from "../helpers";

const json = { "Content-Type": "application/json", Origin: ORIGIN };

interface Menu {
  categories: { products: { id: string; name: string }[] }[];
  rooms: { id: string; name: string; tables: { id: string; label: string }[] }[];
}
interface Tab {
  id: string;
  tableId: string | null;
  orders: { number: string; cancelled: boolean; replaced: string | null; items: { name: string }[] }[];
}

/**
 * "Cambia" from the phone: in Conti aperti a waiter picks the margherita of a table, Nuova comanda
 * opens on that table saying what it replaces, a napoli goes in its place.
 */
test("cambia: dal conto aperto una margherita diventa una napoli", async ({ page }) => {
  await signInUi(page, staff(), "/login", "/admin/comanda");
  await page.waitForURL((url) => url.pathname.startsWith("/admin/comanda"));

  const menu = (await (await page.request.get("/api/v1/admin/orders/menu")).json()) as Menu;
  const products = menu.categories.flatMap((c) => c.products);
  const margherita = products.find((p) => p.name === "Margherita")!;
  // The last table of the last room: the other tests do not use it.
  const table = menu.rooms.at(-1)!.tables.at(-1)!;
  const open = (await (await page.request.get("/api/v1/admin/tabs")).json()) as { tabs: Tab[] };
  for (const t of open.tabs.filter((x) => x.tableId === table.id))
    await page.request.post(`/api/v1/admin/tabs/${t.id}/close`, { data: { method: "CASH" }, headers: json });
  const placed = await page.request.post("/api/v1/admin/orders", {
    data: {
      idempotencyKey: `e2e-${crypto.randomUUID()}`,
      mode: "TABLE",
      tableId: table.id,
      lines: [{ productId: margherita.id, quantity: 1 }],
    },
    headers: json,
  });
  expect(placed.ok(), await placed.text()).toBeTruthy();
  const first = (await placed.json()) as { tabId: string; number: string; label: string };

  await page.goto("/admin/conti");
  await page.getByRole("button", { name: new RegExp(first.label) }).click();
  await page.getByRole("button", { name: "Cambia", exact: true }).click();
  await page.getByRole("button", { name: /1× Margherita/ }).click();
  await page.getByRole("button", { name: "Cambia 1 cosa" }).click();

  await page.waitForURL((url) => url.pathname.startsWith("/admin/comanda"));
  await expect(page.getByText(`Cambio · ${first.label}`).first()).toBeVisible();
  await expect(page.getByText("Al posto di: 1× Margherita").first()).toBeVisible();
  await page.getByRole("searchbox", { name: "Cerca nel menu" }).fill("Napoli");
  await page.getByRole("button", { name: /^Napoli/ }).first().click();
  await page.getByRole("button", { name: "No", exact: true }).click();
  await page.getByRole("button", { name: /Rivedi il cambio/ }).click();
  await page.getByRole("button", { name: "Invia il cambio" }).click();
  await expect(page.getByText(/Cambio inviato/)).toBeVisible();
  // Sent: the comanda is empty again, no longer a change.
  await expect(page.getByText("Al posto di: 1× Margherita")).toHaveCount(0);

  const tab = (await (await page.request.get(`/api/v1/admin/tabs/${first.tabId}`)).json()) as Tab;
  // The margherita's comanda had nothing else: cancelled; the napoli says what it replaced.
  expect(tab.orders.find((o) => o.number === first.number)!.cancelled).toBe(true);
  const change = tab.orders.find((o) => o.number !== first.number)!;
  expect(change.replaced).toBe("1× Margherita");
  expect(change.items.map((i) => i.name)).toEqual(["Napoli"]);
  await page.request.post(`/api/v1/admin/tabs/${first.tabId}/close`, { data: { method: "CASH" }, headers: json });
});
