/**
 * Seeds the database: restaurant settings, opening hours, allergens, Le Palme Pub's menu
 * (data/lepalme/menu.json) and the bootstrap accounts. Safe to run on every deploy: it only adds
 * what is missing and never overwrites what the back office changed.
 *
 *   npm run db:seed
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const envFile = path.resolve(here, "../../../../.env");
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const { getDb } = await import("../client");
const { seedReference } = await import("./reference");
const { loadCatalog } = await import("./import-catalog");
const { seedLePalmeMenu } = await import("./lepalme-menu");
const { seedAccounts } = await import("./accounts");

const db = getDb();
try {
  const catalog = loadCatalog();
  await seedReference(db, catalog);
  const report = await seedLePalmeMenu(db);
  const accounts = await seedAccounts(db);
  console.log("[seed] reference data ready (settings, hours, allergens)");
  console.log("[seed] Le Palme menu", JSON.stringify(report));
  console.log(
    accounts.length ? `[seed] accounts created: ${accounts.join(", ")}` : "[seed] no new bootstrap accounts",
  );
  if ((await db.user.count({ where: { role: "SUPER_ADMIN" } })) === 0) {
    console.warn(
      "[seed] nessun super admin: imposta SEED_ADMIN_EMAIL, SEED_ADMIN_PASSWORD e SEED_ADMIN_NAME e rilancia il seed (o il deploy).",
    );
  }
} finally {
  await db.$disconnect();
}
