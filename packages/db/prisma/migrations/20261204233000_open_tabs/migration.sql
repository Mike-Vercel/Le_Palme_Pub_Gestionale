-- Open tables and takeaways ("conti"): every comanda of a table, from the first to the last
-- addition, until it is paid.
CREATE TYPE "TabKind" AS ENUM ('TABLE', 'TAKEAWAY');

ALTER TYPE "PrintJobKind" ADD VALUE 'TAB_MOVED';

CREATE TABLE "tabs" (
    "id" UUID NOT NULL,
    "kind" "TabKind" NOT NULL,
    "tableId" UUID,
    "tableName" TEXT,
    "customerName" TEXT,
    "customerPhone" TEXT,
    "pickupAt" TIMESTAMP(3),
    "covers" INTEGER NOT NULL DEFAULT 0,
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "openedById" UUID,
    "openedByName" TEXT,
    "closedAt" TIMESTAMP(3),
    "closedById" UUID,
    "closedByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "tabs_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "tabs_closedAt_openedAt_idx" ON "tabs"("closedAt", "openedAt");
CREATE INDEX "tabs_tableId_closedAt_idx" ON "tabs"("tableId", "closedAt");
ALTER TABLE "tabs" ADD CONSTRAINT "tabs_tableId_fkey" FOREIGN KEY ("tableId") REFERENCES "dining_tables"("id") ON DELETE SET NULL ON UPDATE CASCADE;
-- One open tab per table: two waiters opening the same table at once end up in the same one.
CREATE UNIQUE INDEX "tabs_one_open_per_table" ON "tabs"("tableId") WHERE "closedAt" IS NULL AND "tableId" IS NOT NULL;

ALTER TABLE "orders" ADD COLUMN "tabId" UUID, ADD COLUMN "tabSequence" INTEGER;
CREATE INDEX "orders_tabId_idx" ON "orders"("tabId");
ALTER TABLE "orders" ADD CONSTRAINT "orders_tabId_fkey" FOREIGN KEY ("tabId") REFERENCES "tabs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "print_jobs" ADD COLUMN "detail" TEXT;

ALTER TABLE "categories" ADD COLUMN "needsPreparation" BOOLEAN NOT NULL DEFAULT true;
-- Drinks are handed over at the counter: a takeaway addition of drinks only does not print.
UPDATE "categories" SET "needsPreparation" = false
WHERE "sourceProvider" = 'lepalme' AND "sourceId" IN ('bibite', 'birre-33', 'birre-66', 'aperitivi', 'cocktail');
