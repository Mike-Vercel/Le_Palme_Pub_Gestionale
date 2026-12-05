import { modifierGroupInput } from "@lepalme/validation";
import { apiRoute, json, MENU_BODY_BYTES } from "@/server/http";
import { saveModifierGroup } from "@/server/services/admin/catalog";

export const POST = apiRoute(
  { auth: "catalog:edit", maxBodyBytes: MENU_BODY_BYTES },
  async ({ body, viewer }) =>
    json(await saveModifierGroup(await body(modifierGroupInput), viewer!), { status: 201 }),
);
