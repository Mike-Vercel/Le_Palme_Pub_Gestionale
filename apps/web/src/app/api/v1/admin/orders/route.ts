import { adminOrdersQuery, staffOrderInput } from "@lepalme/validation";
import { apiRoute, json } from "@/server/http";
import { listAdminOrders } from "@/server/services/admin/orders";
import { placeStaffOrder } from "@/server/services/orders/staff";

export const GET = apiRoute({ auth: "orders:read" }, async ({ query }) =>
  listAdminOrders(query(adminOrdersQuery)),
);

// "Nuova comanda" from a waiter's phone: accepted and sent to the printers at once.
export const POST = apiRoute({ auth: "orders:manage" }, async ({ body, viewer }) =>
  json(await placeStaffOrder(await body(staffOrderInput), viewer!), { status: 201 }),
);
