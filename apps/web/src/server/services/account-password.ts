import "server-only";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import type { Viewer } from "../auth/session";
import { audit } from "../audit";
import { db } from "../db";
import { AppError } from "../errors";

/**
 * The signed-in person changes their own password: the temporary one given by an admin at the
 * first sign-in, or any time later. The current session stays open, every other one is closed.
 */
export async function changeOwnPassword(
  viewer: Viewer,
  input: { currentPassword: string; newPassword: string },
): Promise<void> {
  const account = await db.account.findFirst({
    where: { userId: viewer.userId, providerId: "credential" },
    select: { id: true, password: true },
  });
  const valid =
    !!account?.password &&
    (await verifyPassword({ hash: account.password, password: input.currentPassword }));
  if (!valid)
    throw new AppError("VALIDATION_FAILED", "La password attuale non è corretta.", {
      fieldErrors: { currentPassword: ["La password attuale non è corretta."] },
    });
  const hash = await hashPassword(input.newPassword);
  await db.$transaction(async (tx) => {
    await tx.account.update({ where: { id: account!.id }, data: { password: hash } });
    await tx.user.update({ where: { id: viewer.userId }, data: { mustChangePassword: false } });
    await tx.session.deleteMany({ where: { userId: viewer.userId, id: { not: viewer.sessionId } } });
    await audit(
      { actor: viewer, action: "account.password_changed", entityType: "User", entityId: viewer.userId },
      tx,
    );
  });
}
