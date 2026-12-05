import { tabPrintInput } from "@lepalme/validation";
import { apiRoute, parseId } from "@/server/http";
import { listTabPrints, reprintTab } from "@/server/services/printing/admin";

/** "Ristampa": how each comanda of the tab printed, and the printers to choose from. */
export const GET = apiRoute<{ id: string }>({ auth: "orders:read" }, ({ params }) =>
  listTabPrints(parseId(params.id, "Conto")),
);

/** Print comande of the tab again: where they normally go, or on one printer. */
export const POST = apiRoute<{ id: string }>(
  { auth: "orders:manage", rateLimit: { name: "order-reprint", limit: 30, windowSeconds: 60, by: "user" } },
  async ({ params, body, viewer }) =>
    reprintTab(parseId(params.id, "Conto"), await body(tabPrintInput), viewer!),
);
