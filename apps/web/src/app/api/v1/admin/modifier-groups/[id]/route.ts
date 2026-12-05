import { modifierGroupInput } from "@lepalme/validation";
import { apiRoute, parseId, MENU_BODY_BYTES } from "@/server/http";
import { saveModifierGroup } from "@/server/services/admin/catalog";

export const PUT = apiRoute<{ id: string }>(
  { auth: "catalog:edit", maxBodyBytes: MENU_BODY_BYTES },
  async ({ params, body, viewer }) =>
    saveModifierGroup(await body(modifierGroupInput), viewer!, parseId(params.id, "Gruppo")),
);
