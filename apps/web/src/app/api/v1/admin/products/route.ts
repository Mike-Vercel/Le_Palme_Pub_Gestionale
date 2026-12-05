import { productInput } from "@lepalme/validation";
import { apiRoute, json, MENU_BODY_BYTES } from "@/server/http";
import { saveProduct } from "@/server/services/admin/catalog";

export const POST = apiRoute(
  { auth: "catalog:edit", maxBodyBytes: MENU_BODY_BYTES },
  async ({ body, viewer }) => json(await saveProduct(await body(productInput), viewer!), { status: 201 }),
);
