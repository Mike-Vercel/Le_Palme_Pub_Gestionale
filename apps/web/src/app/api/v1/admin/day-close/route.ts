import { dayCloseInput } from "@lepalme/validation";
import { apiRoute } from "@/server/http";
import { closeDay, dayCloseScreen } from "@/server/services/admin/day-close";

/** The day so far (since the last closure) and the closures already done. */
export const GET = apiRoute({ auth: "day:close" }, async () => dayCloseScreen());

/** "Chiusura": the report is kept as it is and printed at the till. */
export const POST = apiRoute(
  { auth: "day:close", rateLimit: { name: "day-close", limit: 10, windowSeconds: 60, by: "user" } },
  async ({ body, viewer }) => closeDay(await body(dayCloseInput), viewer!),
);
