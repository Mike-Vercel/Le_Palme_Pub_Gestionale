import { printerInput } from "@lepalme/validation";
import { apiRoute, parseId } from "@/server/http";
import { deletePrinter, savePrinter } from "@/server/services/printing/admin";

export const PUT = apiRoute<{ id: string }>({ auth: "printing:manage" }, async ({ params, body, viewer }) =>
  savePrinter(await body(printerInput), viewer!, parseId(params.id, "Stampante")),
);

export const DELETE = apiRoute<{ id: string }>({ auth: "printing:manage" }, async ({ params, viewer }) => {
  await deletePrinter(parseId(params.id, "Stampante"), viewer!);
  return { ok: true as const };
});
