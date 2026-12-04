import "server-only";
import { randomBytes, randomInt } from "node:crypto";
import type { Role } from "@lepalme/types";
import { hashPassword } from "better-auth/crypto";
import { getAuth } from "../../auth/auth";
import { db, type Prisma } from "../../db";
import { AppError } from "../../errors";
import { logger } from "../../logger";

/** No 0/o, 1/l/i: read aloud or copied by hand on a phone without mistakes. */
const TEMPORARY_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

/** "palme-k7m2-x9qa": given by the admin, changed by the person at the first sign-in. */
export function newTemporaryPassword(): string {
  const group = () =>
    Array.from({ length: 4 }, () => TEMPORARY_ALPHABET[randomInt(TEMPORARY_ALPHABET.length)]).join("");
  return `palme-${group()}-${group()}`;
}

/**
 * Creates a staff or rider account. Without a password the person receives a link to choose one
 * (nobody, not even the admin, ever knows it). With `mustChangePassword` the given password is a
 * temporary one: the person must replace it before using the gestionale.
 */
export async function createTeamAccount(
  input: {
    name: string;
    email: string;
    role: Exclude<Role, "CUSTOMER">;
    password?: string | undefined;
    mustChangePassword?: boolean;
  },
  tx: Prisma.TransactionClient = db,
): Promise<{ userId: string; invited: boolean }> {
  const email = input.email.trim().toLowerCase();
  if (await tx.user.findUnique({ where: { email }, select: { id: true } })) {
    throw new AppError(
      "CONFLICT",
      "Esiste già un account con questa e-mail: usa un indirizzo dedicato al lavoro.",
    );
  }
  const password = input.password ?? randomBytes(24).toString("base64url");
  const user = await tx.user.create({
    data: {
      email,
      name: input.name,
      emailVerified: true,
      role: input.role,
      mustChangePassword: input.mustChangePassword ?? false,
    },
  });
  // Better Auth stores credential accounts with the user id as account id.
  await tx.account.create({
    data: {
      userId: user.id,
      providerId: "credential",
      accountId: user.id,
      password: await hashPassword(password),
    },
  });
  return { userId: user.id, invited: !input.password };
}

/**
 * A new temporary password for someone who forgot theirs (the e-mail link needs a working mailbox):
 * signed out everywhere, asked to choose a new one at the next sign-in.
 */
export async function setTemporaryPassword(
  userId: string,
  password: string,
  tx: Prisma.TransactionClient = db,
): Promise<void> {
  const hash = await hashPassword(password);
  const account = await tx.account.findFirst({
    where: { userId, providerId: "credential" },
    select: { id: true },
  });
  if (account) await tx.account.update({ where: { id: account.id }, data: { password: hash } });
  else
    await tx.account.create({
      data: { userId, providerId: "credential", accountId: userId, password: hash },
    });
  await tx.user.update({ where: { id: userId }, data: { mustChangePassword: true } });
  await tx.session.deleteMany({ where: { userId } });
}

/** Sends the "choose your password" e-mail to a new team member (after the transaction commits). */
export async function sendTeamInvite(email: string): Promise<void> {
  try {
    await getAuth().api.requestPasswordReset({ body: { email, redirectTo: "/reimposta-password" } });
  } catch (error) {
    logger.error("team invite e-mail failed", { error, email });
  }
}

/** Disabling signs the person out everywhere immediately. */
export async function setAccountDisabled(
  userId: string,
  disabled: boolean,
  tx: Prisma.TransactionClient = db,
): Promise<void> {
  await tx.user.update({ where: { id: userId }, data: { disabledAt: disabled ? new Date() : null } });
  if (disabled) await tx.session.deleteMany({ where: { userId } });
}
