-- "Scrivi qui": a comanda line written by hand (no product) goes with a menu section, which
-- decides where it prints and under which heading.
ALTER TABLE "order_items" ADD COLUMN "categoryId" UUID;

ALTER TABLE "order_items" ADD CONSTRAINT "order_items_categoryId_fkey"
  FOREIGN KEY ("categoryId") REFERENCES "categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;
