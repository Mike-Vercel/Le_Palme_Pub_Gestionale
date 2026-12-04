import { apiRoute, parseId } from "@/server/http";
import { reopenTab } from "@/server/services/orders/tabs";

/** A table closed by mistake opens again. */
export const POST = apiRoute<{ id: string }>(
  { auth: "orders:manage", rateLimit: { name: "tab-action", limit: 120, windowSeconds: 60, by: "user" } },
  async ({ params, viewer }) => reopenTab(parseId(params.id, "Conto"), viewer!),
);
