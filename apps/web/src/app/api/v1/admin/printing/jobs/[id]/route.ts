import { printJobAction } from "@lepalme/validation";
import { apiRoute, parseId } from "@/server/http";
import { printJobAction as runAction } from "@/server/services/printing/admin";

/** Retry a ticket that could not be printed, or drop one still waiting. */
export const POST = apiRoute<{ id: string }>({ auth: "orders:manage" }, async ({ params, body, viewer }) => {
  const { action } = await body(printJobAction);
  await runAction(parseId(params.id, "Stampa"), action, viewer!);
  return { ok: true as const };
});
