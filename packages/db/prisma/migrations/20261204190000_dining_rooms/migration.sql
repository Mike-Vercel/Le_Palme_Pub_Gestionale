-- Dining rooms and their tables, for table service. Non-destructive: new tables only.
-- CreateTable
CREATE TABLE "dining_rooms" (
    "id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dining_rooms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dining_tables" (
    "id" UUID NOT NULL,
    "roomId" UUID NOT NULL,
    "label" TEXT NOT NULL,
    "seats" INTEGER,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dining_tables_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "dining_rooms_name_key" ON "dining_rooms"("name");

-- CreateIndex
CREATE INDEX "dining_rooms_position_idx" ON "dining_rooms"("position");

-- CreateIndex
CREATE INDEX "dining_tables_roomId_position_idx" ON "dining_tables"("roomId", "position");

-- CreateIndex
CREATE UNIQUE INDEX "dining_tables_roomId_label_key" ON "dining_tables"("roomId", "label");

-- AddForeignKey
ALTER TABLE "dining_tables" ADD CONSTRAINT "dining_tables_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "dining_rooms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Le Palme Pub's rooms, 10 tables each numbered 1–10 (changed later from "Sale e tavoli").
-- Created here, once, so a deploy never brings back a room the owner removed.
INSERT INTO "dining_rooms" ("id", "name", "position", "updatedAt") VALUES
    (gen_random_uuid(), 'Sala 1', 0, CURRENT_TIMESTAMP),
    (gen_random_uuid(), 'Le Palme', 1, CURRENT_TIMESTAMP),
    (gen_random_uuid(), 'Ingresso', 2, CURRENT_TIMESTAMP);

INSERT INTO "dining_tables" ("id", "roomId", "label", "position", "updatedAt")
SELECT gen_random_uuid(), r."id", n::text, n - 1, CURRENT_TIMESTAMP
FROM "dining_rooms" r CROSS JOIN generate_series(1, 10) AS n;
