import { tabMoveInput } from "@lepalme/validation";
import { apiRoute, parseId } from "@/server/http";
import { moveTab } from "@/server/services/orders/tabs";

/** Customers who move: takeaway → table, table → takeaway, one table to another. */
export const POST = apiRoute<{ id: string }>(
  { auth: "orders:manage", rateLimit: { name: "tab-action", limit: 120, windowSeconds: 60, by: "user" } },
  async ({ params, body, viewer }) => moveTab(parseId(params.id, "Conto"), await body(tabMoveInput), viewer!),
);
