import "server-only";
import { firstNameOf } from "@lepalme/domain";
import { betterAuth } from "better-auth";
import { prismaAdapter } from "better-auth/adapters/prisma";
import { APIError } from "better-auth/api";
import { nextCookies } from "better-auth/next-js";
import { bearer } from "better-auth/plugins";
import { getDb } from "../db";
import { brandContext, passwordResetEmail, sendEmail, teamInviteEmail } from "../email";
import { env, siteOrigins } from "../env";

const ROLE_LABELS: Record<string, string> = {
  RIDER: "rider",
  STAFF: "staff",
  ADMIN: "amministratore",
  SUPER_ADMIN: "titolare",
  DEVELOPER: "sviluppatore",
};

function createAuth() {
  const e = env();
  const secure = e.NODE_ENV === "production";

  return betterAuth({
    appName: "Le Palme Pub",
    baseURL: e.BETTER_AUTH_URL ?? e.APP_URL,
    basePath: "/api/auth",
    secret: e.BETTER_AUTH_SECRET,
    database: prismaAdapter(getDb(), { provider: "postgresql" }),
    // The old address keeps working for devices that installed the app from it.
    trustedOrigins: siteOrigins(e),

    // Staff only: accounts are created from Team (and by the seed), never by signing up.
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: 10,
      maxPasswordLength: 128,
      requireEmailVerification: false,
      revokeSessionsOnPasswordReset: true,
      resetPasswordTokenExpiresIn: 3600,
      // A password chosen from the e-mail link replaces the temporary one given by the admin.
      onPasswordReset: async ({ user }) => {
        await getDb().user.update({ where: { id: user.id }, data: { mustChangePassword: false } });
      },
      sendResetPassword: async ({ user, url }) => {
        // A team account that never signed in is receiving its invitation, not a reset.
        const u = await getDb().user.findUnique({
          where: { id: user.id },
          select: { role: true, _count: { select: { sessions: true } } },
        });
        const invite = !!u && u.role !== "CUSTOMER" && u._count.sessions === 0;
        const brand = await brandContext();
        const firstName = firstNameOf(user.name);
        await sendEmail({
          to: user.email,
          email: invite
            ? teamInviteEmail(brand, { firstName, url, roleLabel: ROLE_LABELS[u.role] ?? "del team" })
            : passwordResetEmail(brand, { firstName, url }),
        });
      },
    },

    session: {
      // Sign in once: the session lasts a year of inactivity and slides forward once a day, so a
      // regular customer (or the kitchen tablet) never sees the login again. Disabled accounts are
      // still blocked at once (staff routes skip the cookie cache), and sign-out ends it.
      expiresIn: 60 * 60 * 24 * 365,
      updateAge: 60 * 60 * 24,
      freshAge: 60 * 60 * 24,
      cookieCache: { enabled: true, maxAge: 5 * 60 },
    },

    user: {
      additionalFields: {
        role: { type: "string", required: false, defaultValue: "CUSTOMER", input: false },
        phone: { type: "string", required: false, input: false },
        mustChangePassword: { type: "boolean", required: false, defaultValue: false, input: false },
      },
    },

    rateLimit: {
      enabled: true,
      storage: "database",
      window: 60,
      max: 120,
      customRules: {
        // Per IP: a restaurant Wi-Fi or a mobile carrier NAT can be shared by several people.
        "/sign-in/email": { window: 60, max: 10 },
        "/request-password-reset": { window: 900, max: 3 },
        "/forget-password": { window: 900, max: 3 },
        "/change-password": { window: 300, max: 5 },
      },
    },

    advanced: {
      cookiePrefix: "lepalme",
      useSecureCookies: secure,
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax", secure },
      database: { generateId: "uuid" },
      ipAddress: { ipAddressHeaders: ["x-forwarded-for", "x-real-ip"] },
    },

    databaseHooks: {
      session: {
        create: {
          before: async (session) => {
            const user = await getDb().user.findUnique({
              where: { id: session.userId },
              select: { disabledAt: true, deletedAt: true },
            });
            if (user?.disabledAt || user?.deletedAt) {
              throw new APIError("FORBIDDEN", {
                message: "Questo account è disattivato. Contatta il responsabile del locale.",
              });
            }
          },
        },
      },
    },

    plugins: [bearer(), nextCookies()],
  });
}

type Auth = ReturnType<typeof createAuth>;

const globalForAuth = globalThis as unknown as { __lepalmeAuth?: Auth };

/** Lazily created so that importing auth never requires the environment at build time. */
export function getAuth(): Auth {
  if (!globalForAuth.__lepalmeAuth) globalForAuth.__lepalmeAuth = createAuth();
  return globalForAuth.__lepalmeAuth;
}
