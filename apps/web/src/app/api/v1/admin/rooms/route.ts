import { diningRoomInput } from "@lepalme/validation";
import { apiRoute, json } from "@/server/http";
import { createRoom, listRooms } from "@/server/services/admin/tables";

// Waiters read the rooms to take orders at the table; only the owner changes them.
export const GET = apiRoute({ auth: "orders:read" }, async () => ({ rooms: await listRooms() }));

export const POST = apiRoute({ auth: "tables:manage" }, async ({ body, viewer }) =>
  json({ rooms: await createRoom(await body(diningRoomInput), viewer!) }, { status: 201 }),
);
