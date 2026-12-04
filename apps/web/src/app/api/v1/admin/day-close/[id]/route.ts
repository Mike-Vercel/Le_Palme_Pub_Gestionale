import { apiRoute, parseId } from "@/server/http";
import { getDayClose } from "@/server/services/admin/day-close";

export const GET = apiRoute<{ id: string }>({ auth: "day:close" }, async ({ params }) =>
  getDayClose(parseId(params.id, "Chiusura")),
);
