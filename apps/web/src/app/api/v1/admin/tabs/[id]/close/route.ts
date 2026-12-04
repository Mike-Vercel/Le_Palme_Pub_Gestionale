import { tabCloseInput } from "@lepalme/validation";
import { apiRoute, parseId } from "@/server/http";
import { closeTab } from "@/server/services/orders/tabs";

/** Paid (cash, card or both): the table is free again. */
export const POST = apiRoute<{ id: string }>(
  { auth: "orders:manage", rateLimit: { name: "tab-action", limit: 120, windowSeconds: 60, by: "user" } },
  async ({ params, body, viewer }) =>
    closeTab(parseId(params.id, "Conto"), await body(tabCloseInput), viewer!),
);
