import { orderPrintInput } from "@lepalme/validation";
import { apiRoute, parseId } from "@/server/http";
import { listOrderPrints, reprintOrder } from "@/server/services/printing/admin";

/** Where the order's tickets were printed. */
export const GET = apiRoute<{ id: string }>({ auth: "orders:read" }, async ({ params }) =>
  listOrderPrints(parseId(params.id, "Ordine")),
);

/** Print the order again (all its printers, or one). */
export const POST = apiRoute<{ id: string }>(
  { auth: "orders:manage", rateLimit: { name: "order-reprint", limit: 30, windowSeconds: 60, by: "user" } },
  async ({ params, body, viewer }) => {
    const { printerId } = await body(orderPrintInput);
    return reprintOrder(parseId(params.id, "Ordine"), printerId, viewer!);
  },
);
