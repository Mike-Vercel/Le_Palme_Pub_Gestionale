-- Panini and hamburger print under one heading, "PANINI" (bancone and pizzeria alike).
-- Only if nobody has renamed the heading since the seed set it.
UPDATE "categories" SET "ticketSection" = 'PANINI'
WHERE "sourceProvider" = 'lepalme' AND "sourceId" IN ('panini', 'hamburger')
  AND "ticketSection" = 'PANINI E HAMBURGER';

-- The pizzeria printer (antipasti and pizzas) also gets panini and hamburger. An empty filter
-- already means "the whole comanda", so it is left as it is.
UPDATE "printers" AS p
SET "categoryIds" = ARRAY(
  SELECT DISTINCT x FROM unnest(p."categoryIds" || ARRAY(
    SELECT c."id" FROM "categories" AS c
    WHERE c."sourceProvider" = 'lepalme' AND c."sourceId" IN ('panini', 'hamburger')
  )) AS x
)
WHERE lower(p."name") = 'pizzeria' AND cardinality(p."categoryIds") > 0;
