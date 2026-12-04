-- Temporary passwords given by an administrator must be changed at the first sign-in.
ALTER TABLE "users" ADD COLUMN "mustChangePassword" BOOLEAN NOT NULL DEFAULT false;

-- Heading of the category's section on the printed comanda (ANTIPASTI, PIZZE, BIBITE...).
ALTER TABLE "categories" ADD COLUMN "ticketSection" TEXT;
