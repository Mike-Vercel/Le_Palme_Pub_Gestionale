import { tabRemoveInput } from "@lepalme/validation";
import { apiRoute, parseId } from "@/server/http";
import { removeTabLines } from "@/server/services/orders/tabs";

/** Lines taken off the bill: the stations that printed them get a «TOLTO» ticket. */
export const POST = apiRoute<{ id: string }>(
  { auth: "orders:manage", rateLimit: { name: "tab-action", limit: 120, windowSeconds: 60, by: "user" } },
  async ({ params, body, viewer }) =>
    removeTabLines(parseId(params.id, "Conto"), await body(tabRemoveInput), viewer!),
);
