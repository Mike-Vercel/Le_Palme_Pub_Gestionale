import { passwordChangeInput } from "@lepalme/validation";
import { apiRoute } from "@/server/http";
import { changeOwnPassword } from "@/server/services/account-password";

/** Open to any signed-in person, also while still on a temporary password. */
export const POST = apiRoute(
  { auth: "user", rateLimit: { name: "password-change", limit: 5, windowSeconds: 300, by: "user" } },
  async ({ body, viewer }) => {
    await changeOwnPassword(viewer!, await body(passwordChangeInput));
    return { ok: true as const };
  },
);
