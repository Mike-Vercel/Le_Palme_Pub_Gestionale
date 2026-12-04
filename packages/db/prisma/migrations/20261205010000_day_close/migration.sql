-- End-of-day closure ("chiusura") and how each bill was paid.
ALTER TYPE "PrintJobKind" ADD VALUE 'DAY_CLOSE';

ALTER TABLE "tabs" ADD COLUMN "paidCardCents" INTEGER, ADD COLUMN "paidCashCents" INTEGER;

CREATE TABLE "day_closes" (
    "id" UUID NOT NULL,
    "number" INTEGER NOT NULL,
    "fromAt" TIMESTAMP(3) NOT NULL,
    "closedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedById" UUID,
    "closedByName" TEXT,
    "report" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "day_closes_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "day_closes_number_key" ON "day_closes"("number");
CREATE INDEX "day_closes_closedAt_idx" ON "day_closes"("closedAt");
