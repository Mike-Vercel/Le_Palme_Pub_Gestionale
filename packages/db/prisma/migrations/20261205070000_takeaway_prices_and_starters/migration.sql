-- A dish asked "come antipasto" (a pizza to share before the rest): it prints under ANTIPASTI.
ALTER TABLE "order_items" ADD COLUMN "asStarter" BOOLEAN NOT NULL DEFAULT false;

-- Price to take away when it differs from the table's.
ALTER TABLE "products" ADD COLUMN "takeawayPriceCents" INTEGER;

-- Drinks: €2 at the table, €1.80 to take away (water excluded, and drinks at another price left as
-- they are: the owner sets them in Menu).
UPDATE "products" p
SET "takeawayPriceCents" = 180
FROM "categories" c
WHERE p."categoryId" = c."id"
  AND c."slug" = 'bibite'
  AND p."priceCents" = 200
  AND p."deletedAt" IS NULL
  AND p."name" NOT ILIKE '%acqua%'
  AND p."takeawayPriceCents" IS NULL
  AND NOT EXISTS (SELECT 1 FROM "product_variants" v WHERE v."productId" = p."id");
