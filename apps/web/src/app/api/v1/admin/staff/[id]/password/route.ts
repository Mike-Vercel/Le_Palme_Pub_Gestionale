import { apiRoute, parseId } from "@/server/http";
import { listStaff, resetStaffPassword } from "@/server/services/admin/team";

/** Forgotten password: a new temporary one, shown once to the admin. */
export const POST = apiRoute<{ id: string }>(
  { auth: "staff:manage", rateLimit: { name: "team-password", limit: 20, windowSeconds: 3600, by: "user" } },
  async ({ params, viewer }) => {
    const result = await resetStaffPassword(parseId(params.id, "Account"), viewer!);
    return { staff: await listStaff(), ...result };
  },
);
