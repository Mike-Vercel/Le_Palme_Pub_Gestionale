-- Orders taken at the table by the staff: table, guests (coperti) and who took the order.
ALTER TYPE "FulfillmentType" ADD VALUE 'DINE_IN';

ALTER TABLE "orders" ADD COLUMN "tableId" UUID,
ADD COLUMN "tableName" TEXT,
ADD COLUMN "covers" INTEGER,
ADD COLUMN "takenById" UUID,
ADD COLUMN "takenByName" TEXT;

CREATE INDEX "orders_tableId_placedAt_idx" ON "orders"("tableId", "placedAt");

ALTER TABLE "orders" ADD CONSTRAINT "orders_tableId_fkey" FOREIGN KEY ("tableId") REFERENCES "dining_tables"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Coperto per guest (Le Palme Pub: 1,50 €).
ALTER TABLE "restaurant_settings" ADD COLUMN "coverChargeCents" INTEGER NOT NULL DEFAULT 150;
