import { tabPayInput } from "@lepalme/validation";
import { apiRoute, parseId } from "@/server/http";
import { payTabLines } from "@/server/services/orders/tabs";

/** Someone pays their part before the bill is closed: these lines, in cash or by card. */
export const POST = apiRoute<{ id: string }>(
  { auth: "orders:manage", rateLimit: { name: "tab-action", limit: 120, windowSeconds: 60, by: "user" } },
  async ({ params, body, viewer }) => payTabLines(parseId(params.id, "Conto"), await body(tabPayInput), viewer!),
);
