import "server-only";
import { nextTableLabel } from "@lepalme/domain";
import type { DiningRoomDTO } from "@lepalme/types";
import type {
  diningRoomInput,
  diningRoomRenameInput,
  diningTableAddInput,
  diningTableInput,
} from "@lepalme/validation";
import type { z } from "zod";
import type { Viewer } from "../../auth/session";
import { audit } from "../../audit";
import { db, type Prisma } from "../../db";
import { AppError } from "../../errors";

/**
 * "Sale e tavoli": the pub's dining rooms and their tables, picked by the waiters when they take an
 * order at a table. Every change answers with all the rooms (a few dozen rows), so the screen just
 * replaces what it shows.
 */

type Tx = Prisma.TransactionClient;

export async function listRooms(): Promise<DiningRoomDTO[]> {
  const rooms = await db.diningRoom.findMany({
    orderBy: [{ position: "asc" }, { createdAt: "asc" }],
    include: { tables: { orderBy: [{ position: "asc" }, { createdAt: "asc" }] } },
  });
  return rooms.map((r) => ({
    id: r.id,
    name: r.name,
    tables: r.tables.map((t) => ({ id: t.id, label: t.label, seats: t.seats, isActive: t.isActive })),
  }));
}

async function assertRoomNameFree(tx: Tx, name: string, exceptId?: string): Promise<void> {
  const clash = await tx.diningRoom.findFirst({
    where: { name: { equals: name, mode: "insensitive" }, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true },
  });
  if (clash)
    throw new AppError("VALIDATION_FAILED", `C'è già una sala che si chiama "${name}".`, {
      fieldErrors: { name: ["Nome già usato da un'altra sala."] },
    });
}

async function assertLabelFree(tx: Tx, roomId: string, label: string, exceptId?: string): Promise<void> {
  const clash = await tx.diningTable.findFirst({
    where: {
      roomId,
      label: { equals: label, mode: "insensitive" },
      ...(exceptId ? { id: { not: exceptId } } : {}),
    },
    select: { id: true },
  });
  if (clash)
    throw new AppError("VALIDATION_FAILED", `In questa sala c'è già il tavolo ${label}.`, {
      fieldErrors: { label: ["Già usato in questa sala."] },
    });
}

/* ---------------------------------------------------------------- rooms */

export async function createRoom(
  input: z.output<typeof diningRoomInput>,
  actor: Viewer,
): Promise<DiningRoomDTO[]> {
  await db.$transaction(async (tx) => {
    await assertRoomNameFree(tx, input.name);
    const last = await tx.diningRoom.aggregate({ _max: { position: true } });
    const room = await tx.diningRoom.create({
      data: {
        name: input.name,
        position: (last._max.position ?? -1) + 1,
        tables: {
          create: Array.from({ length: input.tables }, (_, i) => ({ label: String(i + 1), position: i })),
        },
      },
    });
    await audit(
      { actor, action: "room.created", entityType: "DiningRoom", entityId: room.id, after: input },
      tx,
    );
  });
  return listRooms();
}

export async function renameRoom(
  id: string,
  input: z.output<typeof diningRoomRenameInput>,
  actor: Viewer,
): Promise<DiningRoomDTO[]> {
  await db.$transaction(async (tx) => {
    const before = await tx.diningRoom.findUnique({ where: { id } });
    if (!before) throw new AppError("NOT_FOUND", "Sala non trovata.");
    await assertRoomNameFree(tx, input.name, id);
    await tx.diningRoom.update({ where: { id }, data: { name: input.name } });
    await audit(
      {
        actor,
        action: "room.renamed",
        entityType: "DiningRoom",
        entityId: id,
        before: { name: before.name },
        after: input,
      },
      tx,
    );
  });
  return listRooms();
}

/** Removes a room with all its tables. */
export async function deleteRoom(id: string, actor: Viewer): Promise<DiningRoomDTO[]> {
  await db.$transaction(async (tx) => {
    const before = await tx.diningRoom.findUnique({
      where: { id },
      include: { tables: { select: { label: true } } },
    });
    if (!before) throw new AppError("NOT_FOUND", "Sala non trovata.");
    await tx.diningRoom.delete({ where: { id } });
    await audit(
      {
        actor,
        action: "room.deleted",
        entityType: "DiningRoom",
        entityId: id,
        before: { name: before.name, tables: before.tables.map((t) => t.label) },
      },
      tx,
    );
  });
  return listRooms();
}

/** New order of the rooms: `ids` must list every room exactly once. */
export async function reorderRooms(ids: string[], actor: Viewer): Promise<DiningRoomDTO[]> {
  await db.$transaction(async (tx) => {
    const existing = await tx.diningRoom.findMany({ select: { id: true } });
    const unique = new Set(ids);
    if (
      unique.size !== ids.length ||
      unique.size !== existing.length ||
      existing.some((r) => !unique.has(r.id))
    )
      throw new AppError("CONFLICT", "Le sale sono cambiate nel frattempo: ricarica la pagina.");
    for (const [position, id] of ids.entries())
      await tx.diningRoom.update({ where: { id }, data: { position } });
    await audit({ actor, action: "rooms.reordered", entityType: "DiningRoom", after: { ids } }, tx);
  });
  return listRooms();
}

/* ---------------------------------------------------------------- tables */

export async function addTable(
  roomId: string,
  input: z.output<typeof diningTableAddInput>,
  actor: Viewer,
): Promise<DiningRoomDTO[]> {
  await db.$transaction(async (tx) => {
    const room = await tx.diningRoom.findUnique({
      where: { id: roomId },
      include: { tables: { select: { label: true, position: true } } },
    });
    if (!room) throw new AppError("NOT_FOUND", "Sala non trovata.");
    const label = input.label ?? nextTableLabel(room.tables.map((t) => t.label));
    await assertLabelFree(tx, roomId, label);
    const table = await tx.diningTable.create({
      data: { roomId, label, position: Math.max(-1, ...room.tables.map((t) => t.position)) + 1 },
    });
    await audit(
      {
        actor,
        action: "table.created",
        entityType: "DiningTable",
        entityId: table.id,
        after: { room: room.name, label },
      },
      tx,
    );
  });
  return listRooms();
}

export async function updateTable(
  id: string,
  input: z.output<typeof diningTableInput>,
  actor: Viewer,
): Promise<DiningRoomDTO[]> {
  await db.$transaction(async (tx) => {
    const before = await tx.diningTable.findUnique({ where: { id } });
    if (!before) throw new AppError("NOT_FOUND", "Tavolo non trovato.");
    await assertLabelFree(tx, before.roomId, input.label, id);
    await tx.diningTable.update({
      where: { id },
      data: { label: input.label, seats: input.seats, isActive: input.isActive },
    });
    await audit(
      {
        actor,
        action: "table.updated",
        entityType: "DiningTable",
        entityId: id,
        before: { label: before.label, seats: before.seats, isActive: before.isActive },
        after: input,
      },
      tx,
    );
  });
  return listRooms();
}

export async function deleteTable(id: string, actor: Viewer): Promise<DiningRoomDTO[]> {
  await db.$transaction(async (tx) => {
    const before = await tx.diningTable.findUnique({
      where: { id },
      include: { room: { select: { name: true } } },
    });
    if (!before) throw new AppError("NOT_FOUND", "Tavolo non trovato.");
    await tx.diningTable.delete({ where: { id } });
    await audit(
      {
        actor,
        action: "table.deleted",
        entityType: "DiningTable",
        entityId: id,
        before: { room: before.room.name, label: before.label },
      },
      tx,
    );
  });
  return listRooms();
}
