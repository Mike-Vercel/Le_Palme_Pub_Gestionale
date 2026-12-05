import { apiRoute, parseId } from "@/server/http";
import { undoTabPayment } from "@/server/services/orders/tabs";

/** A payment recorded by mistake: its lines are to be paid again. */
export const DELETE = apiRoute<{ id: string; paymentId: string }>(
  { auth: "orders:manage", rateLimit: { name: "tab-action", limit: 120, windowSeconds: 60, by: "user" } },
  async ({ params, viewer }) =>
    undoTabPayment(parseId(params.id, "Conto"), parseId(params.paymentId, "Pagamento"), viewer!),
);
