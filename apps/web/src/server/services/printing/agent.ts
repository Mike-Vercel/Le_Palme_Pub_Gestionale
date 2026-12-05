import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { printerModel } from "@lepalme/printing";
import type { PrintAgent, Printer, PrinterStatus, Prisma } from "@lepalme/db";
import { z } from "zod";
import { db } from "../../db";
import { audit } from "../../audit";
import { AppError } from "../../errors";
import { logger } from "../../logger";
import { hub, publish } from "../../realtime/bus";
import { renderJob } from "./render";

/**
 * Protocol of the local print service ("Le Palme Stampa").
 *
 * The cloud cannot open connections into the restaurant network, so the print service calls out:
 * POST /api/v1/print-agent/sync reports results and printer states, claims the waiting tickets and,
 * while the restaurant is open, waits up to ~25 s for new ones (instant print on acceptance).
 * While closed it checks every few minutes, letting the database sleep.
 *
 * Duplicates: a claimed ticket has a lease; if the result never arrives (connection lost after
 * printing) the lease expires and the ticket is handed out again, and the print service recognises
 * it from its local journal instead of printing it twice.
 */

export const AGENT_TOKEN_PREFIX = "dps_";
/** Version of public/stampa/lepalme-stampa.mjs: installed copies update themselves to it. */
export const PRINT_AGENT_VERSION = "1.4.0";
/**
 * First version whose self-update works: older copies failed the syntax check of the download
 * and fetched it again at every contact. They are not offered updates (they must be reinstalled).
 */
export const SELF_UPDATE_SINCE = "1.3.0";

/** "1.10.0" > "1.9.2": numeric comparison of dotted versions. */
export function compareVersions(a: string, b: string): number {
  const x = a.split(".").map((n) => Number.parseInt(n, 10) || 0);
  const y = b.split(".").map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  return 0;
}

/** The installed print service can update itself (otherwise it must be installed again). */
export function canSelfUpdate(version: string | null | undefined): boolean {
  return !!version && compareVersions(version, SELF_UPDATE_SINCE) >= 0;
}

/** First version that checks every printer on request ("Controllo stampanti…") and follows moved printers. */
export const CHECK_SINCE = "1.4.0";

export function canCheck(version: string | null | undefined): boolean {
  return !!version && compareVersions(version, CHECK_SINCE) >= 0;
}

/** A printer may only be moved to an address of the restaurant network (never outside it). */
export function isPrivateIPv4(host: string): boolean {
  const parts = host.split(".");
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p) || Number(p) > 255)) return false;
  const [a = 0, b = 0, , d = 0] = parts.map(Number);
  if (d === 0 || d === 255) return false;
  return a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

const MAC = /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/;
/** A claimed ticket is handed out again after this long without a result. */
const LEASE_MS = 90_000;
/** Longest wait for new tickets in one request (well under the function time limit). */
const LONG_POLL_MS = 25_000;
/**
 * While nobody is using the gestionale, the print service checks for tickets this often (a short
 * request each time). A comanda sent then prints within this delay; staff with the app open keep
 * it fully awake instead (see keepPrintersAwake).
 */
export const STANDBY_MS = 60_000;
/** Fully awake for a while after the service starts (installation, first test print). */
const LIVE_AFTER_START_MS = 30 * 60_000;
/** Order tickets not printed within this time are given up (the kitchen has moved on). */
const ORDER_TICKET_MAX_AGE_MS = 3 * 60 * 60_000;
const TEST_TICKET_MAX_AGE_MS = 30 * 60_000;
/**
 * The day-close report waits for the print computer to be switched on again: the automatic closure
 * runs at 6:00, when the till computer is usually off.
 */
const DAY_CLOSE_TICKET_MAX_AGE_MS = 24 * 60 * 60_000;

function ticketMaxAge(kind: string): number {
  if (kind === "TEST") return TEST_TICKET_MAX_AGE_MS;
  if (kind === "DAY_CLOSE") return DAY_CLOSE_TICKET_MAX_AGE_MS;
  return ORDER_TICKET_MAX_AGE_MS;
}
/** Answering within this time = online. */
export const ONLINE_WINDOW_MS = LONG_POLL_MS + 65_000;

export function hashAgentToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function newAgentToken(): { token: string; hash: string; hint: string } {
  const token = AGENT_TOKEN_PREFIX + randomBytes(24).toString("base64url");
  return { token, hash: hashAgentToken(token), hint: token.slice(-4) };
}

export async function authenticateAgent(headers: Headers): Promise<PrintAgent> {
  const auth = headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token.startsWith(AGENT_TOKEN_PREFIX) || token.length > 100)
    throw new AppError("UNAUTHENTICATED", "Chiave del computer di stampa mancante o non valida.");
  const agent = await db.printAgent.findUnique({ where: { tokenHash: hashAgentToken(token) } });
  if (!agent || agent.revokedAt)
    throw new AppError(
      "UNAUTHENTICATED",
      "Chiave non valida: il computer è stato scollegato o la chiave rinnovata.",
    );
  return agent;
}

const STATUSES = [
  "UNKNOWN",
  "ONLINE",
  "PAPER_LOW",
  "PAPER_OUT",
  "COVER_OPEN",
  "OFFLINE",
  "ERROR",
  "UNREACHABLE",
] as const;

export const syncInput = z.object({
  agent: z
    .object({
      version: z.string().max(40).optional(),
      hostname: z.string().max(120).optional(),
      platform: z.string().max(80).optional(),
      startedAt: z.iso.datetime().optional(),
      /** Searching the network right now (the request has arrived). */
      scanning: z.boolean().optional(),
      /** The check asked for has been done: every printer state follows in `statuses`. */
      checked: z.boolean().optional(),
    })
    .default({}),
  /** Network card of each printer, read from the computer's address table. */
  macs: z
    .array(z.object({ printerId: z.uuid(), host: z.string().max(64), mac: z.string().regex(MAC) }))
    .max(50)
    .default([]),
  /** Printers found again at a new address (same network card): Le Palme Pub updates them. */
  moved: z
    .array(
      z.object({
        printerId: z.uuid(),
        from: z.string().max(64),
        host: z.string().max(64),
        mac: z.string().regex(MAC),
      }),
    )
    .max(20)
    .default([]),
  statuses: z
    .array(
      z.object({
        printerId: z.uuid(),
        status: z.enum(STATUSES),
        detail: z.string().max(300).nullable().optional(),
      }),
    )
    .max(50)
    .default([]),
  results: z
    .array(
      z.object({
        jobId: z.uuid(),
        ok: z.boolean(),
        /** The printer confirmed the page came out. */
        confirmed: z.boolean().optional(),
        /** Already printed earlier (found in the local journal). */
        duplicate: z.boolean().optional(),
        error: z.string().max(500).nullable().optional(),
        warning: z.string().max(300).nullable().optional(),
        /** Worth trying again later (printer unreachable, out of paper...). */
        retryable: z.boolean().optional(),
      }),
    )
    .max(100)
    .default([]),
  /** Hand out waiting tickets. */
  /** Printers found on the restaurant network (port open), after a search. */
  discovered: z
    .object({
      printers: z
        .array(
          z.object({
            host: z.string().max(255),
            port: z.number().int().min(1).max(65535),
            /** fpmate: Epson fiscal printer (RT), never driven with raw ESC/POS. */
            kind: z.enum(["escpos", "fpmate"]).optional(),
          }),
        )
        .max(64),
    })
    .optional(),
  claim: z.boolean().default(true),
  /** Wait for new tickets when there are none (only while the restaurant is open). */
  wait: z.boolean().default(false),
});
export type SyncInput = z.infer<typeof syncInput>;

/** What the print service needs to reach a printer. */
function agentPrinter(p: Printer) {
  const model = printerModel(p.model);
  return {
    id: p.id,
    name: p.name,
    transport: p.transport,
    host: p.host,
    port: p.port,
    target: p.target,
    mac: p.macAddress,
    statusProtocol: p.statusCheck ? model.capabilities.status : "none",
    confirm: model.capabilities.confirm,
  };
}

function backoffMs(attempts: number): number {
  return Math.min(60_000, 5_000 * 2 ** Math.max(0, attempts - 1));
}

async function applyResults(agentId: string, results: SyncInput["results"], now: Date): Promise<string[]> {
  const acked: string[] = [];
  const changedOrders = new Set<string | null>();
  for (const r of results) {
    const job = await db.printJob.findFirst({
      where: { id: r.jobId, printer: { agentId } },
      select: {
        id: true,
        status: true,
        attempts: true,
        kind: true,
        createdAt: true,
        orderId: true,
        printerId: true,
      },
    });
    acked.push(r.jobId);
    if (!job || job.status === "PRINTED") continue;
    changedOrders.add(job.orderId);
    if (r.ok) {
      await db.printJob.update({
        where: { id: job.id },
        data: {
          status: "PRINTED",
          printedAt: now,
          confirmed: !!r.confirmed,
          warning: r.warning ?? (r.duplicate ? "Già stampata: risultato ricevuto in ritardo." : null),
          lastError: null,
          leaseUntil: null,
        },
      });
      // A failed ticket of the same order and printer has now been printed: no longer an alert.
      if (job.orderId && (job.kind === "ORDER_AUTO" || job.kind === "ORDER_REPRINT"))
        await db.printJob.updateMany({
          where: {
            orderId: job.orderId,
            printerId: job.printerId,
            status: "FAILED",
            kind: { in: ["ORDER_AUTO", "ORDER_REPRINT"] },
          },
          data: { status: "CANCELLED", lastError: "Sostituita da una stampa riuscita." },
        });
      continue;
    }
    if (job.status === "CANCELLED" || job.status === "FAILED") continue;
    const giveUp = !r.retryable || now.getTime() - job.createdAt.getTime() > ticketMaxAge(job.kind);
    await db.printJob.update({
      where: { id: job.id },
      data: giveUp
        ? { status: "FAILED", lastError: r.error ?? "Stampa non riuscita.", leaseUntil: null }
        : {
            status: "PENDING",
            lastError: r.error ?? "Stampa non riuscita, nuovo tentativo a breve.",
            leaseUntil: null,
            notBefore: new Date(now.getTime() + backoffMs(job.attempts)),
          },
    });
  }
  for (const orderId of changedOrders)
    await publish(["kitchen"], { type: "print.updated", printerId: null, orderId });
  return acked;
}

const BLOCKED_STATUSES = new Set(["PAPER_OUT", "COVER_OPEN", "OFFLINE", "ERROR", "UNREACHABLE"]);

async function applyMacs(agentId: string, macs: SyncInput["macs"]): Promise<void> {
  for (const m of macs) {
    // Only for the address it was read at (the printer may have been edited meanwhile).
    await db.printer.updateMany({
      where: {
        id: m.printerId,
        agentId,
        transport: "tcp",
        host: m.host,
        OR: [{ macAddress: null }, { NOT: { macAddress: m.mac } }],
      },
      data: { macAddress: m.mac },
    });
  }
}

/** The router gave a printer a new address: same network card, so it is the same printer. */
async function applyMoves(agentId: string, moved: SyncInput["moved"]): Promise<void> {
  for (const m of moved) {
    if (!isPrivateIPv4(m.host) || m.host === m.from) continue;
    const printer = await db.printer.findFirst({
      where: { id: m.printerId, agentId, transport: "tcp", host: m.from },
      select: { id: true, name: true, macAddress: true },
    });
    if (!printer || (printer.macAddress && printer.macAddress !== m.mac)) continue;
    await db.printer.update({
      where: { id: printer.id },
      data: { host: m.host, macAddress: m.mac, status: "UNKNOWN", statusDetail: null, statusAt: null },
    });
    await audit({
      actor: null,
      action: "printing.printer_moved",
      entityType: "Printer",
      entityId: printer.id,
      before: { host: m.from },
      after: { host: m.host, mac: m.mac },
    });
    logger.info("printer found at a new address", { printerId: printer.id, from: m.from, to: m.host });
    // The tickets that could not reach it go now, not after their next wait.
    await db.printJob.updateMany({
      where: { printerId: printer.id, status: "PENDING", notBefore: { gt: new Date() } },
      data: { notBefore: new Date() },
    });
    await publish(["kitchen"], { type: "print.updated", printerId: printer.id, orderId: null });
  }
}

async function applyStatuses(
  agentId: string,
  statuses: SyncInput["statuses"],
  now: Date,
  /** After a check: every state is recorded as fresh, even if unchanged. */
  fresh = false,
): Promise<void> {
  if (statuses.length === 0) return;
  const printers = await db.printer.findMany({
    where: { agentId, id: { in: statuses.map((s) => s.printerId) } },
    select: { id: true, status: true, statusDetail: true, statusAt: true },
  });
  for (const p of printers) {
    const s = statuses.find((x) => x.printerId === p.id)!;
    const detail = s.detail ?? null;
    const changed = p.status !== s.status || p.statusDetail !== detail;
    const stale = fresh || !p.statusAt || now.getTime() - p.statusAt.getTime() > 5 * 60_000;
    if (!changed && !stale) continue;
    await db.printer.update({
      where: { id: p.id },
      data: { status: s.status as PrinterStatus, statusDetail: detail, statusAt: now },
    });
    if (changed) await publish(["kitchen"], { type: "print.updated", printerId: p.id, orderId: null });
    // Ready again (paper changed, switched back on): the waiting tickets go now, not after the backoff.
    if (changed && BLOCKED_STATUSES.has(p.status) && !BLOCKED_STATUSES.has(s.status)) {
      const { count } = await db.printJob.updateMany({
        where: { printerId: p.id, status: "PENDING", notBefore: { gt: now } },
        data: { notBefore: now },
      });
      if (count > 0) await publish([`print:${agentId}`], { type: "print.queued", agentId });
    }
  }
}

/** Gives up tickets that waited too long (computer off for hours): they show as "not printed". */
export async function expireStaleJobs(now = new Date()): Promise<number> {
  const cutoff = (kind: string) => new Date(now.getTime() - ticketMaxAge(kind));
  const stale = {
    OR: [{ status: "PENDING" as const }, { status: "PRINTING" as const, leaseUntil: { lt: now } }],
  };
  const [orders, tests, closes] = await db.$transaction([
    db.printJob.updateMany({
      where: { ...stale, kind: { notIn: ["TEST", "DAY_CLOSE"] }, createdAt: { lt: cutoff("ORDER_AUTO") } },
      data: {
        status: "FAILED",
        lastError: "Non stampata entro 3 ore: il computer di stampa era spento o scollegato.",
      },
    }),
    db.printJob.updateMany({
      where: { ...stale, kind: "TEST", createdAt: { lt: cutoff("TEST") } },
      data: { status: "FAILED", lastError: "Prova non stampata entro 30 minuti." },
    }),
    db.printJob.updateMany({
      where: { ...stale, kind: "DAY_CLOSE", createdAt: { lt: cutoff("DAY_CLOSE") } },
      data: {
        status: "FAILED",
        lastError: "Resoconto non stampato entro 24 ore: ristampalo da Chiusura.",
      },
    }),
  ]);
  return orders.count + tests.count + closes.count;
}

/** Hands out the waiting tickets of this print computer (or those whose lease expired). */
async function claimJobs(agentId: string, printers: Printer[], now: Date) {
  if (printers.length === 0) return [];
  const claimable = {
    printerId: { in: printers.map((p) => p.id) },
    OR: [
      { status: "PENDING" as const, notBefore: { lte: now } },
      { status: "PRINTING" as const, leaseUntil: { lt: now } },
    ],
  };
  const candidates = await db.printJob.findMany({
    where: claimable,
    orderBy: { createdAt: "asc" },
    take: 10,
    select: {
      id: true,
      printerId: true,
      orderId: true,
      kind: true,
      copies: true,
      attempts: true,
      detail: true,
    },
  });
  const jobs: { id: string; printerId: string; kind: string; orderId: string | null; data: string }[] = [];
  for (const c of candidates) {
    // Claimed only if still claimable: two requests of the same computer never get the same ticket.
    const { count } = await db.printJob.updateMany({
      where: { id: c.id, ...claimable },
      data: {
        status: "PRINTING",
        leaseUntil: new Date(now.getTime() + LEASE_MS),
        attempts: { increment: 1 },
      },
    });
    if (count === 0) continue;
    const printer = printers.find((p) => p.id === c.printerId)!;
    try {
      const data = await renderJob(c, printer);
      if (!data) {
        await db.printJob.update({
          where: { id: c.id },
          data: {
            status: "CANCELLED",
            lastError: "Nessun prodotto dell'ordine per questa stampante.",
            leaseUntil: null,
          },
        });
        continue;
      }
      jobs.push({ id: c.id, printerId: c.printerId, kind: c.kind, orderId: c.orderId, data });
    } catch (error) {
      logger.error("print job render failed", { error, jobId: c.id });
      await db.printJob.update({
        where: { id: c.id },
        data: { status: "FAILED", lastError: "Impossibile preparare la comanda.", leaseUntil: null },
      });
    }
  }
  return jobs;
}

/**
 * "In servizio": someone is using the gestionale, or a print was just asked for, so the print
 * computers are fully awake. The pub keeps no opening hours here (no online orders): staff in the
 * app are the only sign that it is working, late nights included.
 */
export async function isServiceTime(now = new Date()): Promise<{ live: boolean }> {
  const awake = await db.printAgent.count({ where: { revokedAt: null, wakeUntil: { gt: now } } });
  return { live: awake > 0 };
}

async function agentMode(agent: PrintAgent, printerIds: string[], now: Date) {
  const t = now.getTime();
  if (agent.wakeUntil && agent.wakeUntil.getTime() > t) return { live: true, delayMs: 0 };
  if (agent.startedAt && t - agent.startedAt.getTime() < LIVE_AFTER_START_MS)
    return { live: true, delayMs: 0 };
  const service = await isServiceTime(now);
  if (service.live) return { live: true, delayMs: 0 };
  // Tickets still waiting (retry later): come back when the next try is due.
  const waiting = await db.printJob.findFirst({
    where: { printerId: { in: printerIds }, status: { in: ["PENDING", "PRINTING"] } },
    orderBy: { notBefore: "asc" },
    select: { notBefore: true },
  });
  if (waiting) return { live: true, delayMs: Math.max(0, Math.min(60_000, waiting.notBefore.getTime() - t)) };
  return { live: false, delayMs: STANDBY_MS };
}

/**
 * Listens for "tickets queued" before claiming, so a ticket queued between the claim and the wait
 * is never missed. Without the realtime connection it falls back to short waits.
 */
async function workWaiter(agentId: string) {
  let woke = false;
  let wake: (() => void) | null = null;
  let unsubscribe: (() => void) | null = null;
  try {
    unsubscribe = await hub.subscribe([`print:${agentId}`], () => {
      woke = true;
      wake?.();
    });
  } catch (error) {
    logger.warn("print wait without realtime", { error });
  }
  return {
    wait(ms: number, signal: AbortSignal): Promise<void> {
      if (woke || signal.aborted) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          wake = null;
          resolve();
        };
        const timer = setTimeout(done, unsubscribe ? ms : Math.min(ms, 3_000));
        wake = done;
        signal.addEventListener("abort", done, { once: true });
      });
    },
    close() {
      unsubscribe?.();
    },
  };
}

/**
 * Printers left without a print computer (the one they used was disconnected) go to the only print
 * computer there is. With none or several they wait: someone chooses in Stampanti.
 */
export async function adoptOrphanPrinters(
  client: Prisma.TransactionClient | typeof db = db,
): Promise<{ id: string; name: string; printers: number } | null> {
  const agents = await client.printAgent.findMany({
    where: { revokedAt: null },
    select: { id: true, name: true },
    take: 2,
  });
  if (agents.length !== 1) return null;
  const agent = agents[0]!;
  const { count } = await client.printer.updateMany({
    where: { agentId: null },
    data: { agentId: agent.id, status: "UNKNOWN", statusDetail: null, statusAt: null },
  });
  if (count === 0) return null;
  // It picks up its new printers at once.
  await client.printAgent.update({
    where: { id: agent.id },
    data: { wakeUntil: new Date(Date.now() + 15 * 60_000) },
  });
  await audit(
    {
      actor: null,
      action: "printing.printers_adopted",
      entityType: "PrintAgent",
      entityId: agent.id,
      after: { name: agent.name, printers: count },
    },
    client,
  );
  return { ...agent, printers: count };
}

export async function syncAgent(agent: PrintAgent, input: SyncInput, signal: AbortSignal) {
  const now = new Date();
  const startedAt = input.agent.startedAt ? new Date(input.agent.startedAt) : agent.startedAt;
  const updated = await db.printAgent.update({
    where: { id: agent.id },
    data: {
      lastSeenAt: now,
      startedAt,
      version: input.agent.version ?? agent.version,
      hostname: input.agent.hostname ?? agent.hostname,
      platform: input.agent.platform ?? agent.platform,
      ...(input.discovered ? { discovered: input.discovered.printers, discoveredAt: now } : {}),
      ...(input.agent.checked ? { checkedAt: now } : {}),
    },
  });
  const checkPending = (a: { checkRequestedAt: Date | null; checkedAt: Date | null }) =>
    !input.agent.checked && !!a.checkRequestedAt && (!a.checkedAt || a.checkRequestedAt > a.checkedAt);
  const check = checkPending(updated);
  if (input.discovered) await publish(["kitchen"], { type: "print.updated", printerId: null, orderId: null });
  // The back office asked to search the network again.
  const scan =
    !input.agent.scanning &&
    !!updated.scanRequestedAt &&
    (!updated.discoveredAt || updated.scanRequestedAt > updated.discoveredAt);
  if (!agent.lastSeenAt || now.getTime() - agent.lastSeenAt.getTime() > ONLINE_WINDOW_MS) {
    // Just installed or switched on: printers without a print computer become its own when it is
    // the only one (e.g. the old one was disconnected).
    await adoptOrphanPrinters().catch((error: unknown) => logger.warn("printer adoption failed", { error }));
    await publish(["kitchen"], { type: "print.updated", printerId: null, orderId: null });
  }

  const acked = await applyResults(agent.id, input.results, now);
  await applyMacs(agent.id, input.macs);
  await applyMoves(agent.id, input.moved);
  await applyStatuses(agent.id, input.statuses, now, !!input.agent.checked);
  if (input.agent.checked)
    await publish(["kitchen"], { type: "print.updated", printerId: null, orderId: null });
  await expireStaleJobs(now);

  const printers = await db.printer.findMany({
    where: { agentId: agent.id, isEnabled: true },
    orderBy: { position: "asc" },
  });
  const mode = await agentMode(
    updated,
    printers.map((p) => p.id),
    now,
  );

  // Also without printers yet (just installed): it waits for one to be added instead of asking again.
  const canWait = input.claim && input.wait && mode.live && mode.delayMs === 0 && !scan && !check;
  const waiter = canWait ? await workWaiter(agent.id) : null;
  let jobs: Awaited<ReturnType<typeof claimJobs>> = [];
  let waited = false;
  let scanNow = scan;
  let checkNow = check;
  try {
    jobs = input.claim ? await claimJobs(agent.id, printers, now) : [];
    if (waiter && jobs.length === 0) {
      // A ticket waiting for its next try ends the wait when it is due.
      const due = await db.printJob.findFirst({
        where: { printerId: { in: printers.map((p) => p.id) }, status: "PENDING" },
        orderBy: { notBefore: "asc" },
        select: { notBefore: true },
      });
      const untilDue = due ? Math.max(1_000, due.notBefore.getTime() - Date.now() + 100) : LONG_POLL_MS;
      await waiter.wait(Math.min(LONG_POLL_MS, untilDue), signal);
      waited = true;
      if (!signal.aborted) {
        jobs = await claimJobs(agent.id, printers, new Date());
        // Woken by a search request: say so now, not at the next call.
        const fresh = await db.printAgent.findUnique({
          where: { id: agent.id },
          select: { scanRequestedAt: true, discoveredAt: true, checkRequestedAt: true, checkedAt: true },
        });
        if (fresh) checkNow = checkPending(fresh);
        scanNow =
          !input.agent.scanning &&
          !!fresh?.scanRequestedAt &&
          (!fresh.discoveredAt || fresh.scanRequestedAt > fresh.discoveredAt);
      }
    }
  } finally {
    waiter?.close();
  }

  return {
    agent: { id: agent.id, name: agent.name },
    ...(canSelfUpdate(input.agent.version) ? { latestVersion: PRINT_AGENT_VERSION } : {}),
    scan: scanNow,
    /** Check every printer now and report all their states ("Controllo stampanti…"). */
    check: checkNow,
    /** The request waited for tickets (a quick answer after waiting is a wake-up, not a loop). */
    waited,
    printers: printers.map(agentPrinter),
    jobs,
    acked,
    next: {
      mode: mode.live ? ("live" as const) : ("standby" as const),
      delayMs: jobs.length ? 0 : mode.delayMs,
    },
    serverTime: new Date().toISOString(),
  };
}
