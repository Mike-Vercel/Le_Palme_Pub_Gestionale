import { expect, ORIGIN, signInUi, staff, test } from "../helpers";

const json = { "Content-Type": "application/json", Origin: ORIGIN };

interface Tab {
  id: string;
  label: string;
  customerName: string | null;
  orders: { number: string; items: { name: string; modifiers: { name: string }[] }[] }[];
}

/**
 * Takeaway on the phone: the pizzas first, then who collects it. The menu search goes to the top of
 * the screen while typing, so what it finds is not under the keyboard; a cuddiruni made rosso reads
 * "Cuddiruni rosso" in the comanda, on the bill and on the ticket.
 */
test("asporto: prima le pizze, poi nome, ritiro e telefono", async ({ page }) => {
  await signInUi(page, staff(), "/login", "/admin/comanda");
  await page.waitForURL((url) => url.pathname.startsWith("/admin/comanda"));
  await page.getByRole("radio", { name: "Asporto" }).click();
  // No name, time or phone before the pizzas.
  await expect(page.getByLabel("Nome e cognome")).toBeHidden();
  await expect(page.getByText("Prima metti le pizze")).toBeVisible();

  const search = page.getByRole("searchbox", { name: "Cerca nel menu" });
  await search.focus();
  await search.fill("Cuddiruni");
  // The search sits at the top of the screen, under the header: the results show below it.
  await expect.poll(async () => Math.round((await search.boundingBox())?.y ?? 999)).toBeLessThan(140);
  const result = page.getByRole("button", { name: /^Cuddiruni/ }).first();
  await expect(result).toBeInViewport();
  await result.click();
  await page.getByRole("button", { name: "Rosso", exact: true }).click();
  await expect(page.getByRole("dialog").getByText("Cuddiruni rosso")).toBeVisible();
  await page.getByRole("button", { name: "Fatto" }).click();

  await page.getByRole("button", { name: /Rivedi e invia/ }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByText("1× Cuddiruni rosso")).toBeVisible();
  await expect(sheet.getByText("Rosso o Bianco")).toHaveCount(0);
  // Every field inside the black "Chi ritira" box: the time one used to run out of it on the right.
  const box = (await sheet.getByRole("region", { name: "Chi ritira" }).boundingBox())!;
  for (const label of ["Nome e cognome", "Ritiro alle", "Telefono"]) {
    const field = (await sheet.getByLabel(label).boundingBox())!;
    expect(field.x, label).toBeGreaterThanOrEqual(box.x);
    expect(field.x + field.width, label).toBeLessThanOrEqual(box.x + box.width - 8);
  }
  const name = `Asporto E2E ${Date.now() % 100000}`;
  await sheet.getByLabel("Nome e cognome").fill(name);
  await sheet.getByLabel("Telefono").fill("333 765 4321");
  await sheet.getByRole("button", { name: "Invia comanda" }).click();
  await expect(page.getByText(/Comanda #\S+ (inviata|salvata)/)).toBeVisible();

  const { tabs } = (await (await page.request.get("/api/v1/admin/tabs")).json()) as { tabs: Tab[] };
  const open = tabs.find((t) => t.customerName === name);
  expect(open, "l'asporto è aperto col nome").toBeTruthy();
  const tab = (await (await page.request.get(`/api/v1/admin/tabs/${open!.id}`)).json()) as Tab;
  const item = tab.orders[0]!.items[0]!;
  expect(item.name).toBe("Cuddiruni rosso");
  expect(item.modifiers).toEqual([]);
  await page.request.post(`/api/v1/admin/tabs/${open!.id}/close`, {
    data: { method: "CASH" },
    headers: json,
  });
});
