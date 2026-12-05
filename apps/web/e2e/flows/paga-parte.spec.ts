import { expect, ORIGIN, signInUi, staff, test } from "../helpers";

const json = { "Content-Type": "application/json", Origin: ORIGIN };
const shots = process.env.E2E_SHOTS;

interface Menu {
  coverChargeCents: number;
  categories: { products: { id: string; name: string; priceCents: number }[] }[];
  rooms: { id: string; name: string; tables: { id: string; label: string }[] }[];
}
interface Tab {
  id: string;
  tableId: string | null;
  paidCents: number;
  paidCovers: number;
}

/**
 * "Paga una parte" at a table of three: the coperti are there with the dishes, and the waiter picks
 * how many people this one pays for ("pago io per 2"): two coperti and a margherita.
 */
test("paga una parte: anche i coperti, per quante persone paga", async ({ page }) => {
  await signInUi(page, staff(), "/login", "/admin/comanda");
  await page.waitForURL((url) => url.pathname.startsWith("/admin/comanda"));

  const menu = (await (await page.request.get("/api/v1/admin/orders/menu")).json()) as Menu;
  const margherita = menu.categories.flatMap((c) => c.products).find((p) => p.name === "Margherita")!;
  // The table before the last of the last room: the other tests do not use it.
  const table = menu.rooms.at(-1)!.tables.at(-2)!;
  const open = (await (await page.request.get("/api/v1/admin/tabs")).json()) as { tabs: Tab[] };
  for (const t of open.tabs.filter((x) => x.tableId === table.id))
    await page.request.post(`/api/v1/admin/tabs/${t.id}/close`, { data: { method: "CASH" }, headers: json });
  const placed = await page.request.post("/api/v1/admin/orders", {
    data: {
      idempotencyKey: `e2e-${crypto.randomUUID()}`,
      mode: "TABLE",
      tableId: table.id,
      covers: 3,
      lines: [{ productId: margherita.id, quantity: 3 }],
    },
    headers: json,
  });
  expect(placed.ok(), await placed.text()).toBeTruthy();
  const first = (await placed.json()) as { tabId: string; label: string };

  await page.goto("/admin/conti");
  await page.getByRole("button", { name: new RegExp(first.label) }).click();
  await page.getByRole("button", { name: "Paga una parte" }).click();
  const covers = page.getByRole("region", { name: "Coperti" });
  await expect(covers.getByText("3 Coperti")).toBeVisible();
  await covers.getByRole("button", { name: "Aumenta" }).click();
  await covers.getByRole("button", { name: "Aumenta" }).click();
  await page.getByRole("button", { name: /3× Margherita/ }).click();
  const cents = 3 * margherita.priceCents + 2 * menu.coverChargeCents;
  await expect(page.getByText(/Pagano adesso/)).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/paga-parte.png`, fullPage: true });
  // All three margherite chosen with the row: back to one.
  const pizza = page.getByRole("group", { name: "Margherita" });
  await pizza.getByRole("button", { name: "Diminuisci" }).click();
  await pizza.getByRole("button", { name: "Diminuisci" }).click();
  await page.getByRole("button", { name: "Contanti" }).click();
  await expect(page.getByText(/^Pagato € /)).toBeVisible();

  const tab = (await (await page.request.get(`/api/v1/admin/tabs/${first.tabId}`)).json()) as Tab;
  expect(tab.paidCovers).toBe(2);
  expect(tab.paidCents).toBe(cents - 2 * margherita.priceCents);
  // The bill says so.
  await expect(page.getByText("2 di 3 pagati")).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/paga-parte-conto.png`, fullPage: true });
  await page.request.post(`/api/v1/admin/tabs/${first.tabId}/close`, {
    data: { method: "CASH" },
    headers: json,
  });
});
