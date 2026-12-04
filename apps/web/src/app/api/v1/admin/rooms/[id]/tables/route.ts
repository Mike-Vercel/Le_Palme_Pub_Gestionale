import { diningTableAddInput } from "@lepalme/validation";
import { apiRoute, json, parseId } from "@/server/http";
import { addTable } from "@/server/services/admin/tables";

export const POST = apiRoute<{ id: string }>({ auth: "tables:manage" }, async ({ params, body, viewer }) =>
  json(
    { rooms: await addTable(parseId(params.id, "Sala"), await body(diningTableAddInput), viewer!) },
    { status: 201 },
  ),
);
