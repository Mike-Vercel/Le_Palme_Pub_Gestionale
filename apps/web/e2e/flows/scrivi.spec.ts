import { expect, ORIGIN, signInUi, staff, test } from "../helpers";

const json = { "Content-Type": "application/json", Origin: ORIGIN };

interface Item {
  name: string;
  variant: string | null;
  quantity: number;
  unitPriceCents: number;
  modifiers: { name: string; removed: boolean }[];
}
interface Tab {
  id: string;
  customerName: string | null;
  orders: { items: Item[] }[];
}
interface Menu {
  categories: { products: { id: string; name: string; priceCents: number }[] }[];
  pizzaExtras: { name: string; priceCents: number | null }[];
}

/**
 * "Scrivi la comanda": the order typed like a message, in a hurry, read back as dishes (the
 * familiare with what goes on and off each half, a margherita with patatine on top, two cokes),
 * what is not on the menu left out to correct; then in the comanda and sent as usual.
 */
test("scrivi la comanda: un messaggio diventa la comanda", async ({ page }) => {
  await signInUi(page, staff(), "/login", "/admin/comanda");
  await page.waitForURL((url) => url.pathname.startsWith("/admin/comanda"));
  const dialog = page.getByRole("dialog");
  const menu = (await (await page.request.get("/api/v1/admin/orders/menu")).json()) as Menu;
  const price = (name: string) =>
    menu.categories.flatMap((c) => c.products).find((p) => p.name === name)!.priceCents;
  const wurstel = menu.pizzaExtras.find((e) => e.name === "Wurstel")?.priceCents ?? 100;

  const name = `Scritta E2E ${Date.now() % 100000}`;
  await page.getByRole("button", { name: /^Scrivi la comanda/ }).click();
  await dialog
    .getByLabel("La comanda scritta")
    .fill(
      [
        `asporto ${name}`,
        "1 famialire 1/2 margherita con wurstel e 1/2 capricciosa - carciofi",
        "1 margherria + patatine",
        "2 coca",
        "xyz qualcosa",
      ].join("\n"),
    );
  await dialog.getByRole("button", { name: "Leggi" }).click();

  await expect(dialog.getByText("Ho capito così")).toBeVisible();
  const read = dialog.getByRole("list", { name: "Piatti capiti" });
  await expect(read.getByText("1× Margherita / Capricciosa")).toBeVisible();
  await expect(read.getByText("Familiare · metà e metà")).toBeVisible();
  await expect(read.getByText(/\+ Wurstel · metà Margherita/)).toBeVisible();
  await expect(read.getByText("Senza carciofi · metà capricciosa")).toBeVisible();
  await expect(read.getByText(/\+ Patatine/)).toBeVisible();
  await expect(read.getByText("2× Coca Cola")).toBeVisible();
  await expect(read.getByText("Non l'ho trovato nel menu")).toBeVisible();
  await expect(dialog.getByText(`Asporto · ${name}`)).toBeVisible();
  await dialog.getByRole("button", { name: /^Metti in comanda/ }).click();

  // Straight to the summary, the takeaway already named.
  await expect(dialog.getByText("Margherita / Capricciosa")).toBeVisible();
  await expect(dialog.getByLabel("Nome e cognome")).toHaveValue(name);
  await dialog.getByRole("button", { name: "Invia comanda" }).click();
  await expect(page.getByText(/Comanda #\S+ (inviata|salvata)/)).toBeVisible();
  // What was not understood is still written, to correct.
  await expect(page.getByText("Ci sono righe da correggere")).toBeVisible();

  const { tabs } = (await (await page.request.get("/api/v1/admin/tabs")).json()) as { tabs: Tab[] };
  const open = tabs.find((t) => t.customerName === name)!;
  expect(open, "l'asporto è aperto col nome scritto").toBeTruthy();
  const tab = (await (await page.request.get(`/api/v1/admin/tabs/${open.id}`)).json()) as Tab;
  const items = tab.orders[0]!.items;
  expect(items.map((i) => [i.name, i.quantity])).toEqual([
    ["Margherita / Capricciosa", 1],
    ["Margherita", 1],
    ["Coca Cola", 2],
  ]);
  expect(items[0]).toMatchObject({
    variant: "Familiare · metà e metà",
    unitPriceCents: price("Margherita") + price("Capricciosa") + 200 + wurstel,
  });
  expect(items[0]!.modifiers).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ removed: false, name: "Wurstel · metà Margherita" }),
      expect.objectContaining({ removed: true, name: "Carciofi · metà Capricciosa" }),
    ]),
  );
  expect(items[1]!.modifiers).toEqual([expect.objectContaining({ removed: false, name: "Patatine" })]);

  await page.request.post(`/api/v1/admin/tabs/${open.id}/close`, { data: { method: "CASH" }, headers: json });
});
