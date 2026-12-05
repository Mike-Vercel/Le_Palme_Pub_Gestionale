import { expect, ORIGIN, signInUi, staff, test } from "../helpers";

const json = { "Content-Type": "application/json", Origin: ORIGIN };

interface Item {
  name: string;
  quantity: number;
  asStarter: boolean;
  modifiers: { name: string; removed: boolean }[];
}
interface Tab {
  id: string;
  label: string;
  customerName: string | null;
  orders: { number: string; items: Item[] }[];
}

/**
 * A pizza on the phone: once added it asks "come antipasto?" and what to leave out; "Aggiunte" offers
 * the salumi, not the bar's Disaronno; a dish added by mistake is swiped away on its menu row. In
 * Conti aperti the comande of the bill read as one, and "Comanda" shows it under its headings.
 */
test("pizza: antipasto, senza, salumi, swipe elimina, conto in una card", async ({ page }) => {
  await signInUi(page, staff(), "/login", "/admin/comanda");
  await page.waitForURL((url) => url.pathname.startsWith("/admin/comanda"));
  await page.getByRole("radio", { name: "Asporto" }).click();
  const search = page.getByRole("searchbox", { name: "Cerca nel menu" });
  const dialog = page.getByRole("dialog");

  // Margherita come antipasto, senza mozzarella.
  await search.fill("Margherita");
  await page
    .getByRole("button", { name: /^Margherita/ })
    .first()
    .click();
  await expect(dialog.getByText("È come antipasto?")).toBeVisible();
  await dialog.getByRole("button", { name: "Sì, come antipasto" }).click();
  await dialog.getByRole("button", { name: /^Mozzarella/ }).click();
  await expect(dialog.getByRole("button", { name: /Senza mozzarella/ })).toBeVisible();
  await dialog.getByRole("button", { name: "Fatto" }).click();

  // Napoli with salame piccante: the pizza's toppings, no bar additions.
  await search.fill("Napoli");
  await page
    .getByRole("button", { name: /^Napoli/ })
    .first()
    .click();
  await dialog.getByRole("button", { name: "Aggiunte" }).click();
  await expect(dialog.getByRole("button", { name: /Salame piccante/ })).toBeVisible();
  await expect(dialog.getByText("Disaronno")).toHaveCount(0);
  await expect(dialog.getByPlaceholder("Es. Nduja, Patatine")).toBeVisible();
  await dialog.getByRole("button", { name: /Salame piccante/ }).click();
  await dialog.getByRole("button", { name: /^Conferma/ }).click();
  await expect(dialog).toBeHidden();

  // A diavola by mistake: swiped left on its menu row, "Elimina".
  await search.fill("Diavola");
  const diavola = page.getByRole("button", { name: /^Diavola/ }).first();
  await diavola.click();
  await dialog.getByRole("button", { name: "No", exact: true }).click();
  await expect(diavola.getByLabel("1 in comanda")).toBeVisible();
  const box = (await diavola.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width - 20, y);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width - 260, y, { steps: 12 });
  await page.mouse.up();
  await page.getByRole("button", { name: "Elimina" }).click();
  await expect(page.getByText("Tolta 1× Diavola")).toBeVisible();
  await expect(diavola.getByLabel("Aggiungi")).toBeVisible();

  await page.getByRole("button", { name: /Rivedi e invia/ }).click();
  const name = `Pizza E2E ${Date.now() % 100000}`;
  await dialog.getByLabel("Nome e cognome").fill(name);
  await dialog.getByRole("button", { name: "Invia comanda" }).click();
  await expect(page.getByText(/Comanda #\S+ (inviata|salvata)/)).toBeVisible();

  const { tabs } = (await (await page.request.get("/api/v1/admin/tabs")).json()) as { tabs: Tab[] };
  const open = tabs.find((t) => t.customerName === name)!;
  expect(open, "l'asporto è aperto col nome").toBeTruthy();
  const first = (await (await page.request.get(`/api/v1/admin/tabs/${open.id}`)).json()) as Tab;
  const items = first.orders[0]!.items;
  expect(items.map((i) => i.name)).toEqual(["Margherita", "Napoli"]);
  expect(items[0]!.asStarter).toBe(true);
  expect(items[0]!.modifiers).toEqual([
    expect.objectContaining({ removed: true, name: expect.stringMatching(/^Mozzarella/) }),
  ]);
  expect(items[1]!.modifiers).toEqual([expect.objectContaining({ removed: false, name: "Salame piccante" })]);

  // A second comanda for the same customer: one more napoli with salame.
  const menu = (await (await page.request.get("/api/v1/admin/orders/menu")).json()) as {
    categories: { products: { id: string; name: string }[] }[];
  };
  const napoli = menu.categories.flatMap((c) => c.products).find((p) => p.name === "Napoli")!;
  const more = await page.request.post("/api/v1/admin/orders", {
    data: {
      idempotencyKey: `e2e-${crypto.randomUUID()}`,
      mode: "TAKEAWAY",
      tabId: open.id,
      lines: [
        {
          productId: napoli.id,
          quantity: 1,
          extras: [{ name: "Salame piccante", priceCents: 100, quantity: 1 }],
        },
      ],
    },
    headers: json,
  });
  expect(more.ok(), await more.text()).toBeTruthy();

  await page.goto("/admin/conti");
  await page.getByRole("button", { name: new RegExp(open.label) }).click();
  // One card for the whole bill: the two napoli add up.
  const bill = dialog.getByRole("region", { name: "Ordine" });
  await expect(bill).toHaveCount(1);
  await expect(bill.getByText("2× Napoli")).toBeVisible();
  await expect(bill.getByText(/Aggiunta 1 #/)).toBeVisible();

  await dialog.getByRole("button", { name: "Comanda", exact: true }).click();
  const starters = dialog.getByRole("region", { name: "ANTIPASTI" });
  const pizze = dialog.getByRole("region", { name: "PIZZE" });
  await expect(starters.getByText("1× Margherita")).toBeVisible();
  await expect(pizze.getByText("2× Napoli")).toBeVisible();
  await expect(pizze.getByText(/2 pezzi · /)).toBeVisible();
  await expect(pizze.getByText(/l.uno/)).toBeVisible();
  await expect(dialog.getByText("Totale", { exact: true })).toBeVisible();

  await page.request.post(`/api/v1/admin/tabs/${open.id}/close`, { data: { method: "CASH" }, headers: json });
});
