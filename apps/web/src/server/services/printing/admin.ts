import "server-only";
import { CODE_PAGES, PRINTER_MODELS } from "@lepalme/printing";
import type {
  PrintAgentDTO,
  PrintAgentKeyDTO,
  PrintAlertDTO,
  PrinterCheckDTO,
  PrinterDTO,
  PrintingOverviewDTO,
  PrintJobDTO,
  PrintPreviewDTO,
  TabPrintsDTO,
  TabReprintResultDTO,
} from "@lepalme/types";
import type { printerInput, TabPrintInput } from "@lepalme/validation";
import type { PrintAgent, Printer, PrinterStatus, Prisma } from "@lepalme/db";
import type { z } from "zod";
import type { Viewer } from "../../auth/session";
import { audit } from "../../audit";
import { db } from "../../db";
import { AppError } from "../../errors";
import { publish } from "../../realtime/bus";
import {
  ONLINE_WINDOW_MS,
  adoptOrphanPrinters,
  STANDBY_MS,
  canCheck,
  canSelfUpdate,
  expireStaleJobs,
  isServiceTime,
  newAgentToken,
} from "./agent";
import { nudgeAgents, queueMergedReprint, queueReprint, queueTest } from "./queue";
import { previewText, printerProfile } from "./render";

export const AGENT_SCRIPT_PATH = "/stampa/lepalme-stampa.mjs";

const STATUS_MESSAGE: Record<PrinterStatus, string> = {
  UNKNOWN: "Stato sconosciuto",
  ONLINE: "Pronta",
  PAPER_LOW: "Carta quasi finita",
  PAPER_OUT: "Carta finita",
  COVER_OPEN: "Coperchio aperto",
  OFFLINE: "Non pronta (offline)",
  ERROR: "Errore della stampante",
  UNREACHABLE: "Non raggiungibile in rete",
};

function agentState(agent: PrintAgent, live: boolean, now: Date): PrintAgentDTO["state"] {
  if (!agent.lastSeenAt) return "never";
  const silence = now.getTime() - agent.lastSeenAt.getTime();
  if (silence <= ONLINE_WINDOW_MS) return "online";
  if (!live && silence <= STANDBY_MS + 3 * 60_000) return "standby";
  return "offline";
}

function toAgentDTO(
  a: PrintAgent,
  live: boolean,
  now: Date,
  printers: Pick<Printer, "name" | "host" | "port">[] = [],
): PrintAgentDTO {
  const found = Array.isArray(a.discovered)
    ? (a.discovered as { host: string; port: number; kind?: "escpos" | "fpmate" }[])
    : [];
  return {
    id: a.id,
    name: a.name,
    tokenHint: a.tokenHint,
    state: agentState(a, live, now),
    lastSeenAt: a.lastSeenAt?.toISOString() ?? null,
    startedAt: a.startedAt?.toISOString() ?? null,
    version: a.version,
    needsReinstall: !!a.version && !canSelfUpdate(a.version),
    hostname: a.hostname,
    platform: a.platform,
    createdAt: a.createdAt.toISOString(),
    discovered: found.map((d) => ({
      host: d.host,
      port: d.port,
      kind: d.kind ?? "escpos",
      printerName: printers.find((p) => p.host === d.host)?.name ?? null,
    })),
    discoveredAt: a.discoveredAt?.toISOString() ?? null,
    scanning: !!a.scanRequestedAt && (!a.discoveredAt || a.scanRequestedAt > a.discoveredAt),
  };
}

function toPrinterDTO(
  p: Printer & { agent: PrintAgent | null },
  counts: { pending: number; failed: number },
): PrinterDTO {
  const profile = printerProfile(p);
  return {
    id: p.id,
    name: p.name,
    role: p.role,
    model: p.model,
    modelName: `${profile.model.brand} ${profile.model.name}`,
    agentId: p.agentId,
    agentName: p.agent?.name ?? null,
    transport: p.transport as PrinterDTO["transport"],
    host: p.host,
    port: p.port,
    target: p.target,
    paperWidthMm: p.paperWidthMm,
    columns: p.columns,
    effectiveColumns: profile.columns,
    codePage: p.codePage,
    copies: p.copies,
    showPrices: p.showPrices,
    autoPrint: p.autoPrint,
    printCancellations: p.printCancellations,
    categoryIds: p.categoryIds,
    sideCategoryIds: p.sideCategoryIds,
    sideWithCategoryIds: p.sideWithCategoryIds,
    fulfillmentTypes: p.fulfillmentTypes,
    statusCheck: p.statusCheck,
    isEnabled: p.isEnabled,
    status: p.status,
    statusDetail: p.statusDetail,
    statusAt: p.statusAt?.toISOString() ?? null,
    pendingJobs: counts.pending,
    failedJobs: counts.failed,
  };
}

const jobInclude = {
  printer: { select: { name: true } },
  order: { select: { displayNumber: true } },
} as const;

function toJobDTO(j: Prisma.PrintJobGetPayload<{ include: typeof jobInclude }>): PrintJobDTO {
  return {
    id: j.id,
    printerId: j.printerId,
    printerName: j.printer.name,
    orderId: j.orderId,
    orderNumber: j.order?.displayNumber ?? null,
    kind: j.kind,
    status: j.status,
    attempts: j.attempts,
    lastError: j.lastError,
    warning: j.warning,
    confirmed: j.confirmed,
    createdAt: j.createdAt.toISOString(),
    printedAt: j.printedAt?.toISOString() ?? null,
    notBefore: j.notBefore.toISOString(),
  };
}

async function jobCounts(now: Date) {
  const since = new Date(now.getTime() - 24 * 60 * 60_000);
  const rows = await db.printJob.groupBy({
    by: ["printerId", "status"],
    where: {
      OR: [{ status: { in: ["PENDING", "PRINTING"] } }, { status: "FAILED", createdAt: { gte: since } }],
    },
    _count: { _all: true },
  });
  const counts = new Map<string, { pending: number; failed: number }>();
  for (const r of rows) {
    const c = counts.get(r.printerId) ?? { pending: 0, failed: 0 };
    if (r.status === "FAILED") c.failed += r._count._all;
    else c.pending += r._count._all;
    counts.set(r.printerId, c);
  }
  return counts;
}

export async function getPrintingOverview(now = new Date()): Promise<PrintingOverviewDTO> {
  await expireStaleJobs(now);
  const [agents, printers, jobs, categories, service, counts] = await Promise.all([
    db.printAgent.findMany({ where: { revokedAt: null }, orderBy: { createdAt: "asc" } }),
    db.printer.findMany({ include: { agent: true }, orderBy: [{ position: "asc" }, { createdAt: "asc" }] }),
    db.printJob.findMany({ include: jobInclude, orderBy: { createdAt: "desc" }, take: 40 }),
    db.category.findMany({ orderBy: { position: "asc" }, select: { id: true, name: true } }),
    isServiceTime(now),
    jobCounts(now),
  ]);
  return {
    agents: agents.map((a) => toAgentDTO(a, service.live, now, printers)),
    printers: printers.map((p) => toPrinterDTO(p, counts.get(p.id) ?? { pending: 0, failed: 0 })),
    jobs: jobs.map(toJobDTO),
    models: PRINTER_MODELS.map((m) => ({
      id: m.id,
      brand: m.brand,
      name: m.name,
      description: m.description,
      transports: [...m.transports],
      defaults: m.defaults,
      columns: { 58: m.columns[58], 80: m.columns[80] },
      capabilities: {
        cutter: m.capabilities.cutter,
        status: m.capabilities.status,
        confirm: m.capabilities.confirm,
      },
    })),
    codePages: CODE_PAGES.map((c) => ({ id: c.id, label: c.label })),
    categories,
    live: service.live,
    standbyMinutes: Math.round(STANDBY_MS / 60_000),
    agentScriptPath: AGENT_SCRIPT_PATH,
  };
}

/* ------------------------------------------------------------------ print computers */

export async function createPrintAgent(name: string, actor: Viewer): Promise<PrintAgentKeyDTO> {
  const key = newAgentToken();
  const agent = await db.printAgent.create({ data: { name, tokenHash: key.hash, tokenHint: key.hint } });
  await audit({
    actor,
    action: "printing.agent_created",
    entityType: "PrintAgent",
    entityId: agent.id,
    after: { name },
  });
  return { agent: toAgentDTO(agent, true, new Date()), token: key.token };
}

export async function renamePrintAgent(id: string, name: string, actor: Viewer): Promise<void> {
  await db.printAgent.update({ where: { id }, data: { name } });
  await audit({
    actor,
    action: "printing.agent_renamed",
    entityType: "PrintAgent",
    entityId: id,
    after: { name },
  });
}

/** New key: the old one stops working at once (e.g. the installer file went around). */
export async function renewPrintAgentKey(id: string, actor: Viewer): Promise<PrintAgentKeyDTO> {
  const key = newAgentToken();
  const agent = await db.printAgent.update({
    where: { id },
    data: { tokenHash: key.hash, tokenHint: key.hint },
  });
  await audit({ actor, action: "printing.agent_key_renewed", entityType: "PrintAgent", entityId: id });
  return { agent: toAgentDTO(agent, true, new Date()), token: key.token };
}

/** Asks the print computer to search the network for printers (result within seconds). */
export async function scanForPrinters(id: string, actor: Viewer): Promise<void> {
  await db.printAgent.update({
    where: { id },
    data: { scanRequestedAt: new Date(), wakeUntil: new Date(Date.now() + 15 * 60_000) },
  });
  await audit({ actor, action: "printing.agent_scan", entityType: "PrintAgent", entityId: id });
  await nudgeAgents([id]);
}

/**
 * Disconnects a print computer: its key stops working. Its printers go to the print computer left,
 * when there is just one (the old PC replaced by the new one); otherwise they wait for a choice.
 */
export async function deletePrintAgent(id: string, actor: Viewer): Promise<void> {
  const adopted = await db.$transaction(async (tx) => {
    const agent = await tx.printAgent.delete({ where: { id } });
    const adopted = await adoptOrphanPrinters(tx);
    await audit(
      {
        actor,
        action: "printing.agent_deleted",
        entityType: "PrintAgent",
        entityId: id,
        before: { name: agent.name },
        after: adopted ? { printersMovedTo: adopted.name, printers: adopted.printers } : undefined,
      },
      tx,
    );
    return adopted;
  });
  if (adopted) await nudgeAgents([adopted.id]);
  else await publish(["kitchen"], { type: "print.updated", printerId: null, orderId: null });
}

/* ------------------------------------------------------------------ printers */

type PrinterInput = z.infer<typeof printerInput>;

export async function savePrinter(input: PrinterInput, actor: Viewer, id?: string): Promise<PrinterDTO> {
  const model = PRINTER_MODELS.find((m) => m.id === input.model);
  if (!model) throw new AppError("VALIDATION_FAILED", "Modello di stampante non supportato.");
  if (!model.transports.includes(input.transport))
    throw new AppError("VALIDATION_FAILED", `${model.name}: collegamento non supportato.`);
  if (input.agentId && !(await db.printAgent.findFirst({ where: { id: input.agentId, revokedAt: null } })))
    throw new AppError("VALIDATION_FAILED", "Computer di stampa non trovato.");

  const data = {
    name: input.name,
    role: input.role,
    model: input.model,
    agentId: input.agentId,
    transport: input.transport,
    host: input.transport === "tcp" || input.transport === "fpmate" ? input.host : null,
    port: input.port,
    target: input.transport === "tcp" || input.transport === "fpmate" ? null : input.target,
    paperWidthMm: input.paperWidthMm,
    columns: input.columns,
    codePage: input.codePage,
    copies: input.copies,
    showPrices: input.showPrices,
    autoPrint: input.autoPrint,
    printCancellations: input.printCancellations,
    categoryIds: input.categoryIds,
    ...(input.sideCategoryIds !== undefined ? { sideCategoryIds: input.sideCategoryIds } : {}),
    ...(input.sideWithCategoryIds !== undefined ? { sideWithCategoryIds: input.sideWithCategoryIds } : {}),
    fulfillmentTypes: input.fulfillmentTypes,
    statusCheck: input.statusCheck,
    isEnabled: input.isEnabled,
  };
  const before = id ? await db.printer.findUnique({ where: { id } }) : null;
  if (id && !before) throw new AppError("NOT_FOUND", "Stampante non trovata.");
  const connectionChanged =
    !before ||
    before.host !== data.host ||
    before.port !== data.port ||
    before.target !== data.target ||
    before.transport !== data.transport ||
    before.agentId !== data.agentId;
  const printer = id
    ? await db.printer.update({
        where: { id },
        // A new address: the old state no longer says anything (nor the network card read there).
        data: connectionChanged
          ? {
              ...data,
              status: "UNKNOWN",
              statusDetail: null,
              statusAt: null,
              ...(before?.host !== data.host ? { macAddress: null } : {}),
            }
          : data,
        include: { agent: true },
      })
    : await db.printer.create({
        data: { ...data, position: await db.printer.count() },
        include: { agent: true },
      });
  await audit({
    actor,
    action: id ? "printing.printer_updated" : "printing.printer_created",
    entityType: "Printer",
    entityId: printer.id,
    before: before ?? undefined,
    after: data,
  });
  // The print computer picks up the new settings at its next contact: wake it.
  if (printer.agentId) {
    await db.printAgent.update({
      where: { id: printer.agentId },
      data: { wakeUntil: new Date(Date.now() + 15 * 60_000) },
    });
    await nudgeAgents([printer.agentId]);
  }
  const counts = await jobCounts(new Date());
  return toPrinterDTO(printer, counts.get(printer.id) ?? { pending: 0, failed: 0 });
}

export async function deletePrinter(id: string, actor: Viewer): Promise<void> {
  const printer = await db.printer.delete({ where: { id } });
  await audit({
    actor,
    action: "printing.printer_deleted",
    entityType: "Printer",
    entityId: id,
    before: { name: printer.name, host: printer.host, model: printer.model },
  });
}

export async function printTestPage(printerId: string, actor: Viewer): Promise<PrintJobDTO> {
  const printer = await db.printer.findUnique({ where: { id: printerId } });
  if (!printer) throw new AppError("NOT_FOUND", "Stampante non trovata.");
  if (!printer.agentId)
    throw new AppError(
      "VALIDATION_FAILED",
      "Scegli prima il computer di stampa a cui è collegata la stampante.",
    );
  const job = await queueTest(printer.id, printer.agentId, actor.userId);
  await nudgeAgents([printer.agentId]);
  const full = await db.printJob.findUniqueOrThrow({ where: { id: job.id }, include: jobInclude });
  return toJobDTO(full);
}

export async function previewPrinter(printerId: string, orderId: string | null): Promise<PrintPreviewDTO> {
  const printer = await db.printer.findUnique({ where: { id: printerId } });
  if (!printer) throw new AppError("NOT_FOUND", "Stampante non trovata.");
  const order = orderId
    ? await db.order.findUnique({ where: { id: orderId }, select: { id: true, displayNumber: true } })
    : await db.order.findFirst({
        where: { status: { notIn: ["PENDING_PAYMENT", "CANCELLED", "REFUNDED"] } },
        orderBy: { placedAt: "desc" },
        select: { id: true, displayNumber: true },
      });
  const preview = await previewText(printer, order?.id ?? null);
  return { ...preview, orderNumber: order?.displayNumber ?? null };
}

/* ------------------------------------------------------------------ jobs */

export async function printJobAction(
  jobId: string,
  action: "retry" | "cancel",
  actor: Viewer,
): Promise<void> {
  const job = await db.printJob.findUnique({ where: { id: jobId }, include: { printer: true } });
  if (!job) throw new AppError("NOT_FOUND", "Stampa non trovata.");
  if (action === "cancel") {
    if (job.status === "PRINTED") throw new AppError("CONFLICT", "Questa comanda è già stata stampata.");
    await db.printJob.update({
      where: { id: jobId },
      data: {
        status: "CANCELLED",
        leaseUntil: null,
        lastError: job.lastError ?? "Annullata dal gestionale.",
      },
    });
  } else {
    if (job.status === "PRINTED" || job.status === "PRINTING")
      throw new AppError("CONFLICT", "Questa comanda è già stata stampata o è in stampa: usa Ristampa.");
    await db.printJob.update({
      where: { id: jobId },
      data: {
        status: "PENDING",
        notBefore: new Date(),
        leaseUntil: null,
        attempts: 0,
        lastError: null,
        // Retried by hand: counts from now for the 3-hour limit.
        createdAt: new Date(),
      },
    });
    if (job.printer.agentId) {
      await db.printAgent.update({
        where: { id: job.printer.agentId },
        data: { wakeUntil: new Date(Date.now() + 15 * 60_000) },
      });
      await nudgeAgents([job.printer.agentId], job.orderId);
    }
  }
  await audit({
    actor,
    action: `printing.job_${action}`,
    entityType: "PrintJob",
    entityId: jobId,
    after: { orderId: job.orderId, printer: job.printer.name },
  });
  await publish(["kitchen"], { type: "print.updated", printerId: job.printerId, orderId: job.orderId });
}

export async function reprintOrder(orderId: string, printerId: string | null, actor: Viewer) {
  const order = await db.order.findUnique({
    where: { id: orderId },
    select: { id: true, displayNumber: true },
  });
  if (!order) throw new AppError("NOT_FOUND", "Ordine non trovato.");
  const result = await queueReprint(order.id, printerId, actor.userId);
  if (result.printers === 0)
    throw new AppError("VALIDATION_FAILED", "Nessuna stampante attiva collegata a un computer di stampa.");
  await nudgeAgents(result.agentIds, order.id);
  await audit({
    actor,
    action: "printing.order_reprinted",
    entityType: "Order",
    entityId: order.id,
    after: { printerId, printers: result.printers },
  });
  return { printers: result.printers };
}

/**
 * "Ristampa" in Conti aperti: how each comanda of the tab printed (the latest ticket on each printer
 * tells), and the printers to choose from.
 */
export async function listTabPrints(tabId: string): Promise<TabPrintsDTO> {
  const [orders, printers] = await Promise.all([
    db.order.findMany({
      where: { tabId, cancelledAt: null },
      orderBy: { tabSequence: "asc" },
      select: { id: true },
    }),
    db.printer.findMany({
      where: { isEnabled: true, agentId: { not: null } },
      orderBy: { position: "asc" },
      select: { id: true, name: true },
    }),
  ]);
  const jobs = orders.length
    ? await db.printJob.findMany({
        where: { orderId: { in: orders.map((o) => o.id) }, kind: { in: ["ORDER_AUTO", "ORDER_REPRINT"] } },
        orderBy: { createdAt: "asc" },
        select: { orderId: true, printerId: true, status: true },
      })
    : [];
  const latest = new Map<string, Map<string, string>>();
  for (const j of jobs) {
    const byPrinter = latest.get(j.orderId!) ?? new Map<string, string>();
    byPrinter.set(j.printerId, j.status);
    latest.set(j.orderId!, byPrinter);
  }
  return {
    printers,
    orders: orders.map((o) => {
      const states = [...(latest.get(o.id)?.values() ?? [])].filter((s) => s !== "CANCELLED");
      const status = states.some((s) => s === "PENDING" || s === "PRINTING")
        ? "PENDING"
        : states.includes("FAILED")
          ? "FAILED"
          : states.includes("PRINTED")
            ? "PRINTED"
            : "NONE";
      return { orderId: o.id, status };
    }),
  };
}

/** Comande of an open table printed again: where each normally goes, or on the one printer chosen. */
export async function reprintTab(
  tabId: string,
  input: TabPrintInput,
  actor: Viewer,
): Promise<TabReprintResultDTO> {
  const orders = await db.order.findMany({
    where: { tabId, id: { in: input.orderIds }, cancelledAt: null },
    orderBy: { tabSequence: "asc" },
    select: { id: true },
  });
  if (orders.length === 0) throw new AppError("NOT_FOUND", "Comanda non trovata: ricarica la pagina.");
  const printer = input.printerId
    ? await db.printer.findFirst({
        where: { id: input.printerId, isEnabled: true, agentId: { not: null } },
        select: { name: true },
      })
    : null;
  if (input.printerId && !printer)
    throw new AppError(
      "VALIDATION_FAILED",
      "Stampante spenta o senza computer di stampa: scegline un'altra.",
    );
  let comande = 0;
  let tickets = 0;
  const agentIds = new Set<string>();
  const merge = input.merge && orders.length > 1;
  if (merge) {
    // "Unisci": one ticket with all of them.
    const r = await queueMergedReprint(
      orders.map((o) => o.id),
      input.printerId,
      actor.userId,
    );
    if (r.printers > 0) comande = orders.length;
    tickets = r.printers;
    for (const a of r.agentIds) agentIds.add(a);
  } else
    for (const o of orders) {
      const r = await queueReprint(o.id, input.printerId, actor.userId, { onlyItsPart: true });
      if (r.printers === 0) continue;
      comande += 1;
      tickets += r.printers;
      for (const a of r.agentIds) agentIds.add(a);
    }
  if (tickets === 0)
    throw new AppError(
      "VALIDATION_FAILED",
      printer
        ? `Niente da stampare in ${printer.name}: ${orders.length === 1 ? "questa comanda non ha" : "queste comande non hanno"} prodotti per quella postazione.`
        : "Nessuna stampante attiva collegata a un computer di stampa.",
    );
  await nudgeAgents([...agentIds]);
  await audit({
    actor,
    action: "printing.tab_reprinted",
    entityType: "Tab",
    entityId: tabId,
    after: { orderIds: orders.map((o) => o.id), printerId: input.printerId, printers: tickets, merge },
  });
  return { comande, printers: tickets };
}

/** Prints of one order (order page: "stampata su Cucina alle 19:43"). */
export async function listOrderPrints(orderId: string): Promise<{ jobs: PrintJobDTO[]; printers: number }> {
  const [jobs, printers] = await Promise.all([
    db.printJob.findMany({ where: { orderId }, include: jobInclude, orderBy: { createdAt: "asc" } }),
    db.printer.count({ where: { isEnabled: true, agentId: { not: null } } }),
  ]);
  return { jobs: jobs.map(toJobDTO), printers };
}

/* ------------------------------------------------------------------ kitchen alerts */

/** What the kitchen must know about printing right now (shown on the kitchen screen). */
/* ------------------------------------------------------------------ check when the app opens */

/** Asks every print computer with enabled printers to check them now ("Controllo stampanti…"). */
export async function requestPrinterCheck(
  now = new Date(),
): Promise<{ requestedAt: string; printers: number; live: boolean }> {
  const printers = await db.printer.findMany({
    where: { isEnabled: true },
    select: { agentId: true, agent: { select: { revokedAt: true } } },
  });
  const agentIds = [
    ...new Set(printers.flatMap((p) => (p.agentId && !p.agent?.revokedAt ? [p.agentId] : []))),
  ];
  // Restaurant closed: the print computers check in every few minutes, nothing to wait for.
  const { live } = await isServiceTime(now);
  if (live && agentIds.length) {
    await db.printAgent.updateMany({ where: { id: { in: agentIds } }, data: { checkRequestedAt: now } });
    await nudgeAgents(agentIds);
  }
  return { requestedAt: now.toISOString(), printers: printers.length, live };
}

export async function getPrinterCheck(since: Date, now = new Date()): Promise<PrinterCheckDTO> {
  const printers = await db.printer.findMany({
    where: { isEnabled: true },
    include: { agent: true },
    orderBy: { position: "asc" },
  });
  const problems: string[] = [];
  const agents = new Map<string, PrintAgent>();
  for (const p of printers) if (p.agent && !p.agent.revokedAt) agents.set(p.agent.id, p.agent);
  const online = (a: PrintAgent) =>
    !!a.lastSeenAt && now.getTime() - a.lastSeenAt.getTime() <= ONLINE_WINDOW_MS;
  let done = true;
  for (const a of agents.values()) {
    if (!online(a)) {
      problems.push(`Il computer di stampa "${a.name}" non risponde: è acceso e collegato a internet?`);
      continue;
    }
    if (!canCheck(a.version)) {
      if (a.version && !canSelfUpdate(a.version))
        problems.push(
          `"${a.name}" ha una versione vecchia di Le Palme Stampa: reinstallala da Stampanti → Rinnova chiave.`,
        );
      continue;
    }
    if (!a.checkedAt || a.checkedAt < since) done = false;
  }
  const rows = printers.map((p) => {
    const agent = p.agent && !p.agent.revokedAt ? p.agent : null;
    const reachable = !!agent && online(agent);
    const ok = reachable && (p.status === "ONLINE" || p.status === "PAPER_LOW");
    const message = !agent
      ? "Nessun computer di stampa collegato."
      : !reachable
        ? "Il computer di stampa non risponde."
        : (p.statusDetail ?? STATUS_MESSAGE[p.status]);
    // Final only once `done` (a state may still change meanwhile). A computer that does not answer
    // is said once above, not once per printer.
    if (!ok && (!agent || reachable)) problems.push(`${p.name}: ${message}`);
    else if (ok && p.status === "PAPER_LOW") problems.push(`${p.name}: carta quasi finita.`);
    return { id: p.id, name: p.name, status: p.status, ok, message };
  });
  return { requestedAt: since.toISOString(), done, printers: rows, problems };
}

export async function getPrintAlerts(now = new Date()): Promise<PrintAlertDTO[]> {
  const printers = await db.printer.findMany({
    where: { isEnabled: true },
    include: { agent: true },
    orderBy: { position: "asc" },
  });
  if (printers.length === 0) return [];
  const alerts: PrintAlertDTO[] = [];
  const since = new Date(now.getTime() - 6 * 60 * 60_000);
  const [failed, late] = await Promise.all([
    db.printJob.groupBy({
      by: ["printerId"],
      where: { status: "FAILED", kind: { not: "TEST" }, createdAt: { gte: since } },
      _count: { _all: true },
    }),
    db.printJob.groupBy({
      by: ["printerId"],
      where: { status: { in: ["PENDING", "PRINTING"] }, createdAt: { lt: new Date(now.getTime() - 90_000) } },
      _count: { _all: true },
    }),
  ]);
  let service: { live: boolean } | null = null;
  for (const p of printers) {
    const base = { printerId: p.id, printerName: p.name };
    if (!p.agent) {
      if (p.autoPrint)
        alerts.push({ ...base, tone: "warning", message: "Nessun computer di stampa collegato." });
      continue;
    }
    const silent = !p.agent.lastSeenAt || now.getTime() - p.agent.lastSeenAt.getTime() > ONLINE_WINDOW_MS;
    if (silent) {
      service ??= await isServiceTime(now);
      if (service.live)
        alerts.push({
          ...base,
          tone: "danger",
          message: `Il computer di stampa "${p.agent.name}" non risponde: è acceso e collegato a internet?`,
        });
    }
    if (["PAPER_OUT", "COVER_OPEN", "OFFLINE", "ERROR", "UNREACHABLE"].includes(p.status))
      alerts.push({ ...base, tone: "danger", message: p.statusDetail ?? STATUS_MESSAGE[p.status] });
    else if (p.status === "PAPER_LOW")
      alerts.push({ ...base, tone: "warning", message: STATUS_MESSAGE.PAPER_LOW });
    const nFailed = failed.find((f) => f.printerId === p.id)?._count._all ?? 0;
    if (nFailed > 0)
      alerts.push({
        ...base,
        tone: "danger",
        message:
          nFailed === 1
            ? "1 comanda non stampata: ristampala dall'ordine o da Stampanti."
            : `${nFailed} comande non stampate: ristampale dagli ordini o da Stampanti.`,
      });
    const nLate = late.find((f) => f.printerId === p.id)?._count._all ?? 0;
    if (nLate > 0 && !silent)
      alerts.push({
        ...base,
        tone: "warning",
        message: nLate === 1 ? "1 comanda in attesa di stampa." : `${nLate} comande in attesa di stampa.`,
      });
  }
  return alerts;
}
