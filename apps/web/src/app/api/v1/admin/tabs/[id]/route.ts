import { tabUpdateInput } from "@lepalme/validation";
import { apiRoute, parseId } from "@/server/http";
import { getTab, renameTab } from "@/server/services/orders/tabs";

/** One table or takeaway with all its comande. */
export const GET = apiRoute<{ id: string }>({ auth: "orders:read" }, async ({ params }) =>
  getTab(parseId(params.id, "Conto")),
);

/** A name for a takeaway (or a different one). */
export const PATCH = apiRoute<{ id: string }>(
  { auth: "orders:manage", rateLimit: { name: "tab-action", limit: 120, windowSeconds: 60, by: "user" } },
  async ({ params, body, viewer }) => {
    const input = await body(tabUpdateInput);
    return renameTab(parseId(params.id, "Conto"), input.customerName, viewer!);
  },
);
