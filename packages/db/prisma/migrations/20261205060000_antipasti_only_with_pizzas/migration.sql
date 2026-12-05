-- Antipasti, panini and hamburger reach the pizzeria only together with pizzas: a comanda without
-- pizzas prints at the bancone only (owner's decision, 2026-12-05).
ALTER TABLE "printers"
  ADD COLUMN "sideCategoryIds" UUID[] DEFAULT ARRAY[]::UUID[],
  ADD COLUMN "sideWithCategoryIds" UUID[] DEFAULT ARRAY[]::UUID[];

-- The pizzeria printer: its antipasti, panini and hamburger become "only with pizzas". Only when it
-- is set up as the seed and the owner left it (antipasti and pizzas among its sections).
WITH sides AS (
  SELECT array_agg("id") AS ids FROM "categories"
  WHERE "sourceProvider" = 'lepalme'
    AND "sourceId" IN ('stuzzicheria-fredda', 'stuzzicheria-calda', 'panini', 'hamburger')
), pizze AS (
  SELECT array_agg("id") AS ids FROM "categories"
  WHERE "sourceProvider" = 'lepalme' AND "sourceId" IN ('pizze-classiche', 'pizze-speciali', 'pizze-bufala')
)
UPDATE "printers" AS p
SET
  "sideCategoryIds" = ARRAY(SELECT x FROM unnest(p."categoryIds") AS x WHERE x = ANY (s.ids)),
  "sideWithCategoryIds" = z.ids,
  "categoryIds" = ARRAY(SELECT x FROM unnest(p."categoryIds") AS x WHERE NOT (x = ANY (s.ids)))
FROM sides AS s, pizze AS z
WHERE lower(p."name") = 'pizzeria'
  AND s.ids IS NOT NULL AND z.ids IS NOT NULL
  AND p."categoryIds" && s.ids AND p."categoryIds" && z.ids;
