import { staffInput } from "@lepalme/validation";
import { apiRoute } from "@/server/http";
import { createStaff, listStaff } from "@/server/services/admin/team";

export const GET = apiRoute({ auth: "staff:manage" }, async () => ({ staff: await listStaff() }));

/** The new member's temporary password is in this answer only: the admin hands it over. */
export const POST = apiRoute(
  { auth: "staff:manage", rateLimit: { name: "team-create", limit: 20, windowSeconds: 3600, by: "user" } },
  async ({ body, viewer }) => {
    const input = await body(staffInput);
    const { temporaryPassword } = await createStaff(input, viewer!);
    return { staff: await listStaff(), email: input.email.trim().toLowerCase(), temporaryPassword };
  },
);
