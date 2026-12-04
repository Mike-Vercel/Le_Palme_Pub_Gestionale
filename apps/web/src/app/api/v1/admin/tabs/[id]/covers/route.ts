import { tabCoversInput } from "@lepalme/validation";
import { apiRoute, parseId } from "@/server/http";
import { setTabCovers } from "@/server/services/orders/tabs";

/** More (or fewer) guests at an open table: the coperto follows. */
export const POST = apiRoute<{ id: string }>(
  { auth: "orders:manage", rateLimit: { name: "tab-action", limit: 120, windowSeconds: 60, by: "user" } },
  async ({ params, body, viewer }) => {
    const input = await body(tabCoversInput);
    return setTabCovers(parseId(params.id, "Conto"), input.covers, viewer!);
  },
);
