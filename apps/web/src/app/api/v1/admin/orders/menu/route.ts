import { staffMenuProductInput } from "@lepalme/validation";
import { apiRoute, json } from "@/server/http";
import { addToStaffMenu, staffMenu } from "@/server/services/orders/staff";

// Everything the phone needs to take a comanda: menu, rooms and tables, coperto.
export const GET = apiRoute({ auth: "orders:manage" }, async () => staffMenu());

// "Aggiungi al menu": whoever takes the comanda adds what the menu was missing (name, price, section).
export const POST = apiRoute({ auth: "orders:manage" }, async ({ body, viewer }) =>
  json(await addToStaffMenu(await body(staffMenuProductInput), viewer!), { status: 201 }),
);
