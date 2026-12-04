import { printerInput } from "@lepalme/validation";
import { apiRoute, json } from "@/server/http";
import { savePrinter } from "@/server/services/printing/admin";

export const POST = apiRoute({ auth: "printing:manage" }, async ({ body, viewer }) =>
  json(await savePrinter(await body(printerInput), viewer!), { status: 201 }),
);
