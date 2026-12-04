import { apiRoute, parseId } from "@/server/http";
import { printDayClose } from "@/server/services/admin/day-close";

/** A copy of the closure at the till. */
export const POST = apiRoute<{ id: string }>(
  { auth: "day:close", rateLimit: { name: "day-close-print", limit: 20, windowSeconds: 60, by: "user" } },
  async ({ params, viewer }) => printDayClose(parseId(params.id, "Chiusura"), viewer!),
);
