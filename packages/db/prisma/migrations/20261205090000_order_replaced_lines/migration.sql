-- "Cambia" from Conti aperti: the lines of the bill this comanda takes the place of
-- (Margherita → Diavola), and what each station that made them is told on the new comanda.
ALTER TABLE "orders" ADD COLUMN "replaced" JSONB;
