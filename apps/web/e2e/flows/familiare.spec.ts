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
 * "Pizza familiare" from the menu: the first pizza, then "metà e metà" with a second one, an
 * addition on one half; the price adds itself up (the two halves + 2 euro + the addition) and the
 * comanda says which half the addition goes on.
 */
test("pizza familiare: metà e metà con le aggiunte di ogni metà", async ({ page }) => {
  await signInUi(page, staff(), "/login", "/admin/comanda");
  await page.waitForURL((url) => url.pathname.startsWith("/admin/comanda"));
  await page.getByRole("radio", { name: "Asporto" }).click();
  const dialog = page.getByRole("dialog");

  const fresh = (await (await page.request.get("/api/v1/admin/orders/menu")).json()) as Menu;
  const pizzas = fresh.categories.flatMap((c) => c.products);
  const margherita = pizzas.find((p) => p.name === "Margherita")!;
  const napoli = pizzas.find((p) => p.name === "Napoli")!;
  const salame = fresh.pizzaExtras.find((e) => e.name === "Salame piccante")?.priceCents ?? 100;

  // Found by searching too.
  await page.getByRole("searchbox", { name: "Cerca nel menu" }).fill("famil");
  await page.getByRole("button", { name: /^Pizza familiare/ }).click();
  await expect(dialog.getByText("Che pizza?")).toBeVisible();

  await dialog.getByRole("searchbox", { name: "Cerca la pizza della familiare" }).fill("Margherita");
  await dialog.getByRole("button", { name: /^Margherita/ }).click();
  await expect(dialog.getByRole("button", { name: add(margherita.priceCents * 2 + 200) })).toBeVisible();

  await dialog.getByRole("button", { name: /Metà e metà/ }).click();
  await expect(dialog.getByText("L'altra metà")).toBeVisible();
  await dialog.getByRole("searchbox", { name: "Cerca la pizza della familiare" }).fill("Napoli");
  await dialog.getByRole("button", { name: /^Napoli/ }).click();

  const half = dialog.getByRole("region", { name: "Metà Napoli" });
  await half.getByRole("button", { name: /Salame piccante/ }).click();
  const total = margherita.priceCents + napoli.priceCents + 200 + salame;
  await dialog.getByRole("button", { name: add(total) }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Pizza familiare · Margherita & Napoli")).toBeVisible();

  await page.getByRole("searchbox", { name: "Cerca nel menu" }).fill("");
  await page.getByRole("searchbox", { name: "Cerca nel menu" }).blur();
  await expect(
    page.getByRole("button", { name: /^Pizza familiare/ }).getByLabel("1 in comanda"),
  ).toBeVisible();
  // It does not count as a margherita on the Margherita row.
  await expect(
    page
      .getByRole("button", { name: /^Margherita/ })
      .first()
      .getByLabel("Aggiungi"),
  ).toBeVisible();

  await page.getByRole("button", { name: /Rivedi e invia/ }).click();
  await expect(dialog.getByText("Margherita / Napoli")).toBeVisible();
  await expect(dialog.getByText(/Familiare · metà e metà/)).toBeVisible();
  await expect(dialog.getByText(/Salame piccante · metà Napoli/)).toBeVisible();
  const name = `Familiare E2E ${Date.now() % 100000}`;
  await dialog.getByLabel("Nome e cognome").fill(name);
  await dialog.getByRole("button", { name: "Invia comanda" }).click();
  await expect(page.getByText(/Comanda #\S+ (inviata|salvata)/)).toBeVisible();

  const { tabs } = (await (await page.request.get("/api/v1/admin/tabs")).json()) as { tabs: Tab[] };
  const open = tabs.find((t) => t.customerName === name)!;
  expect(open, "l'asporto è aperto col nome").toBeTruthy();
  const tab = (await (await page.request.get(`/api/v1/admin/tabs/${open.id}`)).json()) as Tab;
  const [item] = tab.orders[0]!.items;
  expect(item).toEqual(
    expect.objectContaining({
      name: "Margherita / Napoli",
      variant: "Familiare · metà e metà",
      quantity: 1,
      unitPriceCents: total,
    }),
  );
  expect(item!.modifiers).toEqual([
    expect.objectContaining({ removed: false, name: "Salame piccante · metà Napoli" }),
  ]);

  await page.request.post(`/api/v1/admin/tabs/${open.id}/close`, { data: { method: "CASH" }, headers: json });
});

/** "Aggiungi · € 13,00" */
function add(cents: number): RegExp {
  return new RegExp(`^Aggiungi · €\\s${(cents / 100).toFixed(2).replace(".", ",")}$`);
}
