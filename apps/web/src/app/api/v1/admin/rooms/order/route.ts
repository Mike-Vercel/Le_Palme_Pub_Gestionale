import { reorderInput } from "@lepalme/validation";
import { apiRoute } from "@/server/http";
import { reorderRooms } from "@/server/services/admin/tables";

export const PUT = apiRoute({ auth: "tables:manage" }, async ({ body, viewer }) => ({
  rooms: await reorderRooms((await body(reorderInput)).ids, viewer!),
}));
