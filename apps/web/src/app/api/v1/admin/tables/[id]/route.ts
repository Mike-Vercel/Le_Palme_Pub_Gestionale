import { diningTableInput } from "@lepalme/validation";
import { apiRoute, parseId } from "@/server/http";
import { deleteTable, updateTable } from "@/server/services/admin/tables";

export const PATCH = apiRoute<{ id: string }>(
  { auth: "tables:manage" },
  async ({ params, body, viewer }) => ({
    rooms: await updateTable(parseId(params.id, "Tavolo"), await body(diningTableInput), viewer!),
  }),
);

export const DELETE = apiRoute<{ id: string }>({ auth: "tables:manage" }, async ({ params, viewer }) => ({
  rooms: await deleteTable(parseId(params.id, "Tavolo"), viewer!),
}));
