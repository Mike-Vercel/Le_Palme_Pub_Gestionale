import { printAgentInput } from "@lepalme/validation";
import { apiRoute, json } from "@/server/http";
import { createPrintAgent } from "@/server/services/printing/admin";

/** Adds a print computer: the answer carries its key, shown only this once. */
export const POST = apiRoute({ auth: "printing:manage" }, async ({ body, viewer }) => {
  const { name } = await body(printAgentInput);
  return json(await createPrintAgent(name, viewer!), { status: 201 });
});
