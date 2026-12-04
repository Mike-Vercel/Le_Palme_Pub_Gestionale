import { diningRoomRenameInput } from "@lepalme/validation";
import { apiRoute, parseId } from "@/server/http";
import { deleteRoom, renameRoom } from "@/server/services/admin/tables";

export const PATCH = apiRoute<{ id: string }>(
  { auth: "tables:manage" },
  async ({ params, body, viewer }) => ({
    rooms: await renameRoom(parseId(params.id, "Sala"), await body(diningRoomRenameInput), viewer!),
  }),
);

export const DELETE = apiRoute<{ id: string }>({ auth: "tables:manage" }, async ({ params, viewer }) => ({
  rooms: await deleteRoom(parseId(params.id, "Sala"), viewer!),
}));
