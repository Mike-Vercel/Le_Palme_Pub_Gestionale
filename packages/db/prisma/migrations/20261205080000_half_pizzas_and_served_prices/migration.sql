-- Formats too have a takeaway price (an amaro served at the table or to take away).
ALTER TABLE "product_variants" ADD COLUMN "takeawayPriceCents" INTEGER;

-- Pizza half and half, familiare, and prices typed by the waiter (kept when the bill moves).
ALTER TABLE "order_items" ADD COLUMN "halfProductId" UUID;
ALTER TABLE "order_items" ADD COLUMN "family" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "order_items" ADD COLUMN "priceOverridden" BOOLEAN NOT NULL DEFAULT false;
