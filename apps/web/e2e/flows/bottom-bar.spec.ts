import { expect, signInUi, staff, test } from "../helpers";

/**
 * The phone's bottom bar (Comanda, Conti, Altro) stays at the very bottom of the screen: it steps
 * aside while the keyboard is up and comes back exactly at the bottom once it closes.
 */
test("barra in basso: via con la tastiera, poi di nuovo in fondo", async ({ page }) => {
  await signInUi(page, staff(), "/login", "/admin/comanda");
  await page.waitForURL((url) => url.pathname.startsWith("/admin/comanda"));
  const bar = page.getByRole("navigation", { name: "Navigazione" });
  await expect(bar).toBeVisible();
  const atBottom = async () => {
    const box = await bar.boundingBox();
    const height = await page.evaluate(() => window.innerHeight);
    return box ? Math.round(box.y + box.height) - height : null;
  };
  expect(await atBottom()).toBe(0);

  const search = page.getByRole("searchbox", { name: "Cerca nel menu" });
  await search.focus();
  await expect(bar).toBeHidden();
  await search.blur();
  await expect(bar).toBeVisible();
  await expect.poll(atBottom).toBe(0);
});
