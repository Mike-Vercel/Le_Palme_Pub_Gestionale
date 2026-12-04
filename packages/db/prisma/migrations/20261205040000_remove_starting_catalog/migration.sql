-- The starting catalog this project came from (DIMSUM: ravioli, bao, noodles…, provider "brenvo")
-- leaves the database for good. Its dishes were already retired and its sections hidden, but the
-- sections still showed in Menu and in the printers' section lists. Orders keep their own copy of
-- names and prices; only what is still retired is removed.

-- Combo contents first: a combo's dishes cannot be deleted while a combo lists them.
DELETE FROM "combo_items"
WHERE "comboId" IN (SELECT "id" FROM "products" WHERE "sourceProvider" = 'brenvo' AND "deletedAt" IS NOT NULL)
   OR "productId" IN (SELECT "id" FROM "products" WHERE "sourceProvider" = 'brenvo' AND "deletedAt" IS NOT NULL);

DELETE FROM "products" WHERE "sourceProvider" = 'brenvo' AND "deletedAt" IS NOT NULL;

-- Sections left empty (one still holding a dish brought back from the back office stays).
DELETE FROM "categories" AS c
WHERE c."sourceProvider" = 'brenvo'
  AND NOT EXISTS (SELECT 1 FROM "products" AS p WHERE p."categoryId" = c."id");

DELETE FROM "modifier_groups" WHERE "sourceProvider" = 'brenvo' AND NOT "isActive";
DELETE FROM "coupons" WHERE "sourceProvider" = 'brenvo' AND NOT "isActive";
DELETE FROM "delivery_zones" WHERE "sourceProvider" = 'brenvo' AND NOT "isActive";

-- Printers forget sections that no longer exist (a filter is never emptied: empty means "all").
UPDATE "printers" AS pr
SET "categoryIds" = ARRAY(
  SELECT x FROM unnest(pr."categoryIds") AS x WHERE x IN (SELECT "id" FROM "categories")
)
WHERE cardinality(pr."categoryIds") > 0
  AND EXISTS (SELECT 1 FROM unnest(pr."categoryIds") AS x WHERE x NOT IN (SELECT "id" FROM "categories"))
  AND EXISTS (SELECT 1 FROM unnest(pr."categoryIds") AS x WHERE x IN (SELECT "id" FROM "categories"));
