-- Open tables: part of the bill paid before closing ("le birre le pago io"), and lines taken off a
-- comanda already printed ("TOLTO" ticket at the stations that printed it).
ALTER TYPE "PrintJobKind" ADD VALUE 'ITEMS_REMOVED';

ALTER TABLE "order_items" ADD COLUMN "paidQuantity" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "tab_payments" (
    "id" UUID NOT NULL,
    "tabId" UUID NOT NULL,
    "cashCents" INTEGER NOT NULL DEFAULT 0,
    "cardCents" INTEGER NOT NULL DEFAULT 0,
    "lines" JSONB NOT NULL,
    "createdById" UUID,
    "createdByName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "tab_payments_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "tab_payments_tabId_idx" ON "tab_payments"("tabId");
CREATE INDEX "tab_payments_createdAt_idx" ON "tab_payments"("createdAt");
ALTER TABLE "tab_payments" ADD CONSTRAINT "tab_payments_tabId_fkey" FOREIGN KEY ("tabId") REFERENCES "tabs"("id") ON DELETE CASCADE ON UPDATE CASCADE;
