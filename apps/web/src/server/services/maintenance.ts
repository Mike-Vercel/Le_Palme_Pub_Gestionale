import "server-only";
import { expireTags } from "../cache";
import { db } from "../db";
import { purgeGeoCache } from "../maps";
import { logger } from "../logger";
import { publish } from "../realtime/bus";
import { acceptableFrom } from "@lepalme/domain";
import { notifyStaff, sendReviewRequest } from "./notifications";
import { SETTINGS_TAG, loadRestaurantConfig } from "./restaurant";

/** Orders nobody accepted in time: flagged once and pushed to every staff device. */
export async function escalateWaitingOrders(now = new Date()): Promise<number> {
  const config = await loadRestaurantConfig();
  const limitMs = config.acceptanceEscalationMinutes * 60_000;
  const limit = new Date(now.getTime() - limitMs);
  const candidates = await db.order.findMany({
    where: { status: "RECEIVED", escalatedAt: null, receivedAt: { lt: limit } },
    select: {
      id: true,
      publicId: true,
      status: true,
      isScheduled: true,
      scheduledFor: true,
      fulfillmentType: true,
      routeDurationSeconds: true,
    },
    take: 50,
  });
  // A scheduled order is "waiting" only since its acceptance window opened.
  const waiting = candidates.filter((o) => {
    const from = acceptableFrom(o);
    return !from || now.getTime() - from.getTime() > limitMs;
  });
  for (const o of waiting) {
    const claimed = await db.order.updateMany({
      where: { id: o.id, escalatedAt: null },
      data: { escalatedAt: now },
    });
    if (claimed.count === 0) continue;
    await notifyStaff(o.id, "ORDER_ESCALATION");
    await publish(["kitchen"], {
      type: "order.updated",
      orderId: o.id,
      publicId: o.publicId,
      status: o.status,
      updatedAt: now.toISOString(),
    });
  }
  return waiting.length;
}

/**
 * Scheduled orders whose acceptance window just opened (30 minutes before they must be ready):
 * the kitchen is alerted now — ring and push — and, with automatic acceptance, they are accepted.
 * Each order is alerted once: the staff notification row is the marker.
 */
export async function openScheduledOrders(now = new Date()): Promise<number> {
  const soon = new Date(now.getTime() + 4 * 3_600_000);
  const scheduled = await db.order.findMany({
    where: { status: "RECEIVED", isScheduled: true, scheduledFor: { lte: soon } },
    select: {
      id: true,
      publicId: true,
      status: true,
      isScheduled: true,
      scheduledFor: true,
      fulfillmentType: true,
      routeDurationSeconds: true,
    },
    take: 50,
  });
  let opened = 0;
  for (const o of scheduled) {
    const from = acceptableFrom(o);
    if (from && from > now) continue;
    const alerted = await db.notification.findFirst({
      where: { orderId: o.id, audience: "STAFF", type: "NEW_ORDER" },
      select: { id: true },
    });
    if (alerted) continue;
    opened++;
    await notifyStaff(o.id, "NEW_ORDER");
    await publish(["kitchen"], {
      type: "order.updated",
      orderId: o.id,
      publicId: o.publicId,
      status: o.status,
      updatedAt: now.toISOString(),
    });
    const config = await loadRestaurantConfig();
    if (config.autoAcceptOrders) {
      const { runOrderCommand } = await import("./orders/commands");
      await runOrderCommand(
        o.id,
        { type: "CONFIRM", prepMinutes: config.defaultPrepMinutes },
        { actor: "system", userId: null, note: "Accettazione automatica" },
      ).catch((error: unknown) => logger.error("auto-accept failed", { error, orderId: o.id }));
    }
  }
  return opened;
}

export const REVIEW_REQUEST_DELAY_MINUTES = 5;

/**
 * "Grazie per averci scelto, lascia una recensione": e-mailed 5 minutes after the order was
 * delivered or picked up, once. Orders delivered more than a day ago are left alone (e.g. right
 * after this feature went live, or after downtime), so nobody gets a late, odd request.
 */
export async function sendReviewRequests(now = new Date()): Promise<number> {
  const due = new Date(now.getTime() - REVIEW_REQUEST_DELAY_MINUTES * 60_000);
  const oldest = new Date(now.getTime() - 24 * 3_600_000);
  const orders = await db.order.findMany({
    where: { status: "DELIVERED", reviewRequestedAt: null, deliveredAt: { lte: due, gte: oldest } },
    select: { id: true },
    orderBy: { deliveredAt: "asc" },
    take: 20,
  });
  let sent = 0;
  for (const o of orders) {
    const claimed = await db.order.updateMany({
      where: { id: o.id, reviewRequestedAt: null },
      data: { reviewRequestedAt: now },
    });
    if (claimed.count === 0) continue;
    await sendReviewRequest(o.id);
    sent++;
  }
  return sent;
}

/** Orders still open this long after they were placed (or after their scheduled time) are closed. */
export const ORDER_EXPIRY_HOURS = 12;

const UNACCEPTED = ["PAID", "RECEIVED"] as const;
const ACCEPTED_OPEN = [
  "CONFIRMED",
  "PREPARING",
  "READY_FOR_PICKUP",
  "RIDER_ASSIGNED",
  "RIDER_TO_RESTAURANT",
  "PICKED_UP",
  "ON_THE_WAY",
] as const;

/**
 * Orders left open 12 hours after the order (or its scheduled time) are closed automatically, so
 * the kitchen and the lists never carry yesterday's orders:
 *  - never accepted → cancelled "Scaduto: non accettato entro 12 ore" (no e-mail to the customer);
 *  - accepted and never marked as delivered/picked up → closed as delivered (no review e-mail).
 */
export async function closeExpiredOrders(now = new Date()): Promise<{ cancelled: number; closed: number }> {
  const cutoff = new Date(now.getTime() - ORDER_EXPIRY_HOURS * 3_600_000);
  const orders = await db.order.findMany({
    where: {
      status: { in: [...UNACCEPTED, ...ACCEPTED_OPEN] },
      placedAt: { lt: cutoff },
      OR: [{ scheduledFor: null }, { scheduledFor: { lt: cutoff } }],
    },
    select: { id: true, status: true },
    orderBy: { placedAt: "asc" },
    take: 25,
  });
  let cancelled = 0;
  let closed = 0;
  const { closeExpiredOrder, runOrderCommand } = await import("./orders/commands");
  for (const o of orders) {
    try {
      if ((UNACCEPTED as readonly string[]).includes(o.status)) {
        await runOrderCommand(
          o.id,
          { type: "CANCEL", reason: `Scaduto: non accettato entro ${ORDER_EXPIRY_HOURS} ore` },
          { actor: "system", userId: null, quiet: true },
        );
        cancelled++;
      } else if (await closeExpiredOrder(o.id, now)) {
        closed++;
      }
    } catch (error) {
      // Another instance closed it a moment ago, or a transition is not allowed: next run.
      logger.warn("expired order not closed", { error, orderId: o.id });
    }
  }
  return { cancelled, closed };
}

/** "Blocca ordini per 30 minuti": reopen automatically when the time is up. */
export async function endExpiredPauses(now = new Date()): Promise<boolean> {
  const { count } = await db.restaurantSettings.updateMany({
    where: { id: "default", ordersPaused: true, pausedUntil: { lte: now } },
    data: { ordersPaused: false, pausedUntil: null, pauseReason: null },
  });
  if (count === 0) return false;
  expireTags(SETTINGS_TAG);
  await publish(["catalog", "kitchen"], {
    type: "restaurant.status",
    acceptingOrders: true,
    isPaused: false,
  });
  return true;
}

const DAY = 86_400_000;

/**
 * Retention as stated in the privacy policy: rider positions 30 days, technical records 12 months,
 * closed support requests 24 months. Orders are kept (accounting obligations).
 */
export async function purgeExpiredData(now = new Date()): Promise<Record<string, number>> {
  const ago = (days: number) => new Date(now.getTime() - days * DAY);
  const [riderLocations, idempotency, notifications, emails, tickets, verifications, pushSubs, geo] =
    await Promise.all([
      db.riderLocation.deleteMany({ where: { recordedAt: { lt: ago(30) } } }),
      db.idempotencyRecord.deleteMany({ where: { expiresAt: { lt: now } } }),
      db.notification.deleteMany({ where: { createdAt: { lt: ago(365) } } }),
      db.emailLog.deleteMany({ where: { createdAt: { lt: ago(365) } } }),
      db.supportTicket.deleteMany({
        where: { status: { in: ["RESOLVED", "CLOSED"] }, updatedAt: { lt: ago(730) } },
      }),
      db.verification.deleteMany({ where: { expiresAt: { lt: now } } }),
      db.pushSubscription.deleteMany({
        where: { OR: [{ failedAt: { not: null } }, { orderId: { not: null }, createdAt: { lt: ago(30) } }] },
      }),
      purgeGeoCache(),
    ]);
  // Rate-limit windows are minutes long: anything older than a day is dead weight.
  const rateLimits =
    await db.$executeRaw`DELETE FROM "rate_limits" WHERE "lastRequest" < ${now.getTime() - DAY}`;
  const result = {
    riderLocations: riderLocations.count,
    idempotency: idempotency.count,
    notifications: notifications.count,
    emails: emails.count,
    supportTickets: tickets.count,
    verifications: verifications.count,
    pushSubscriptions: pushSubs.count,
    geoCache: geo,
    rateLimits,
  };
  logger.info("retention purge", result);
  return result;
}
