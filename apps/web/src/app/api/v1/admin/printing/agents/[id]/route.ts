import { printAgentInput } from "@lepalme/validation";
import { apiRoute, parseId } from "@/server/http";
import { deletePrintAgent, renamePrintAgent } from "@/server/services/printing/admin";

export const PATCH = apiRoute<{ id: string }>(
  { auth: "printing:manage" },
  async ({ params, body, viewer }) => {
    const { name } = await body(printAgentInput);
    await renamePrintAgent(parseId(params.id, "Computer"), name, viewer!);
    return { ok: true as const };
  },
);

export const DELETE = apiRoute<{ id: string }>({ auth: "printing:manage" }, async ({ params, viewer }) => {
  await deletePrintAgent(parseId(params.id, "Computer"), viewer!);
  return { ok: true as const };
});
