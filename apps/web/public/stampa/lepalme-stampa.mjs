#!/usr/bin/env node
/**
 * Le Palme Stampa — servizio locale che stampa automaticamente le comande di Le Palme Pub sulle stampanti
 * del ristorante (Epson TM-T20III e altre stampanti termiche ESC/POS).
 *
 * Perché serve: Le Palme Pub vive nel cloud e non può entrare nella rete del locale. Questo programma gira
 * su un computer del ristorante (Windows, Linux o Raspberry Pi), chiede a Le Palme Pub le comande da
 * stampare e le manda alle stampanti in rete (porta 9100) o condivise.
 *
 * Comandi:
 *   node lepalme-stampa.mjs installa --server https://… --chiave dps_…   installa e avvia il servizio
 *   node lepalme-stampa.mjs cerca                         cerca le stampanti nella rete locale
 *   node lepalme-stampa.mjs prova 192.168.1.50 [9100]     stampa una prova senza passare da Le Palme Pub
 *   node lepalme-stampa.mjs stato 192.168.1.50 [9100]     legge lo stato (carta, coperchio)
 *   node lepalme-stampa.mjs avvia                          avvia il servizio in questa finestra
 *   node lepalme-stampa.mjs disinstalla                    toglie l'avvio automatico
 *
 * Nessuna dipendenza esterna: serve solo Node.js 18 o successivo.
 */
import { execFile, spawn } from "node:child_process";
import { randomInt } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const VERSION = "1.4.0";
const SCRIPT = fileURLToPath(import.meta.url);
const SCRIPT_NAME = "lepalme-stampa.mjs";
const TASK_NAME = "Le Palme Stampa";
const SYSTEMD_UNIT = "lepalme-stampa";
const DEFAULT_STATUS_PORT = 47913;
/** A failed self-update is retried after this long (not at every contact with Le Palme Pub). */
const UPDATE_RETRY_MS = 6 * 60 * 60_000;
/** Exit codes understood by the supervisor. */
const EXIT_UPDATED = 75;
const EXIT_ALREADY_RUNNING = 73;

const SYNC_PATH = "/api/v1/print-agent/sync";
const LONG_POLL_TIMEOUT_MS = 70_000;
const SHORT_TIMEOUT_MS = 20_000;
const PROBE_EVERY_MS = 60_000;
/** A printer that cannot print (no paper, cover open, unreachable) is checked this often. */
const PROBE_BLOCKED_EVERY_MS = 5_000;
const BLOCKED = new Set(["PAPER_OUT", "COVER_OPEN", "OFFLINE", "ERROR", "UNREACHABLE"]);
const CONFIRM_TIMEOUT_MS = 15_000;
const STATUS_TIMEOUT_MS = 1_500;
const CONNECT_TIMEOUT_MS = 4_000;
const CONNECT_TRIES = 3;
const JOURNAL_DAYS = 7;
/** A printer silent for this long is looked for on the network by its network card (MAC). */
const RECOVER_AFTER_MS = 45_000;
/** At most one such search per printer this often (when the back office asks: every 2 minutes). */
const RECOVER_EVERY_MS = 10 * 60_000;
const RECOVER_ASKED_EVERY_MS = 2 * 60_000;
/** The network card of a printer is read again at most this often. */
const LEARN_EVERY_MS = 10 * 60_000;

/* ================================================================== paths, config, logging */

function defaultDir() {
  if (process.env.LEPALME_STAMPA_DIR) return process.env.LEPALME_STAMPA_DIR;
  if (process.platform === "win32")
    return path.join(process.env.ProgramData || "C:\\ProgramData", "Le Palme Stampa");
  if (process.platform === "darwin")
    return path.join(os.homedir(), "Library", "Application Support", "Le Palme Stampa");
  return process.getuid?.() === 0 ? "/opt/lepalme-stampa" : path.join(os.homedir(), ".lepalme-stampa");
}

/** Where config, journal and logs live: next to the installed script, or the default folder. */
function dataDir() {
  if (process.env.LEPALME_STAMPA_DIR) return process.env.LEPALME_STAMPA_DIR;
  const here = path.dirname(SCRIPT);
  if (fs.existsSync(path.join(here, "config.json"))) return here;
  return defaultDir();
}

function readConfig(dir) {
  const file = path.join(dir, "config.json");
  if (!fs.existsSync(file)) return null;
  const config = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!config.server || !config.token) throw new Error(`Configurazione incompleta in ${file}.`);
  return config;
}

let logFile = null;

function log(level, message) {
  const line = `${new Date().toISOString()} ${level.padEnd(5)} ${message}`;
  if (level === "ERROR" || level === "WARN") console.error(line);
  else console.log(line);
  if (!logFile) return;
  try {
    const st = fs.statSync(logFile, { throwIfNoEntry: false });
    if (st && st.size > 2_000_000) fs.renameSync(logFile, `${logFile}.1`);
    fs.appendFileSync(logFile, line + os.EOL);
  } catch {
    /* logging must never stop printing */
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ================================================================== ESC/POS protocol */

const DLE_EOT = (n) => Buffer.from([0x10, 0x04, n]);

/**
 * Takes one real-time status byte (answer to DLE EOT) from the incoming bytes. Status bytes have
 * bit 1 and 4 set, bit 0 and 7 clear; Automatic Status Back packets (4 bytes, set by other
 * programs) are skipped; anything else is noise.
 */
export function takeStatusByte(buf) {
  while (buf.length > 0) {
    const b = buf[0];
    if ((b & 0x93) === 0x12) {
      buf.shift();
      return b;
    }
    if ((b & 0x93) === 0x10) {
      if (buf.length < 4) return undefined;
      buf.splice(0, 4);
      continue;
    }
    buf.shift();
  }
  return undefined;
}

/** Waits for "process ID response" 37h 22h d1 d2 d3 d4 00h: the printer has printed everything before it. */
export function processIdMatcher(id) {
  const expected = [0x37, 0x22, ...Buffer.from(id, "ascii"), 0x00];
  return (buf) => {
    for (let i = 0; i + expected.length <= buf.length; i++) {
      if (expected.every((v, k) => buf[i + k] === v)) {
        buf.splice(0, i + expected.length);
        return true;
      }
    }
    return undefined;
  };
}

/** Printer state from the DLE EOT 1/2/3/4 answers (Epson bit layout). */
export function classifyStatus({ s1, s2 = null, s3 = null, s4 = null }) {
  const coverOpen = s2 !== null && (s2 & 0x04) !== 0;
  const paperOut = (s4 !== null && (s4 & 0x60) === 0x60) || (s2 !== null && (s2 & 0x20) !== 0);
  if (coverOpen) return { status: "COVER_OPEN", detail: "Coperchio aperto: chiudilo bene.", blocking: true };
  if (paperOut)
    return { status: "PAPER_OUT", detail: "Carta finita: metti un rotolo nuovo.", blocking: true };
  if (s2 !== null && (s2 & 0x40) !== 0) {
    if (s3 !== null && (s3 & 0x08) !== 0)
      return {
        status: "ERROR",
        detail: "Taglierina bloccata: apri il coperchio, togli la carta inceppata e riaccendi la stampante.",
        blocking: true,
      };
    if (s3 !== null && (s3 & 0x40) !== 0)
      return { status: "ERROR", detail: "Testina troppo calda: attendi qualche minuto.", blocking: true };
    return { status: "ERROR", detail: "Errore della stampante: spegnila e riaccendila.", blocking: true };
  }
  if ((s1 & 0x08) !== 0)
    return { status: "OFFLINE", detail: "Stampante non pronta (offline).", blocking: true };
  if (s4 !== null && (s4 & 0x0c) === 0x0c)
    return { status: "PAPER_LOW", detail: "Carta quasi finita: prepara un rotolo nuovo.", blocking: false };
  return { status: "ONLINE", detail: null, blocking: false };
}

class PrintError extends Error {
  constructor(message, { retryable = true, status = null } = {}) {
    super(message);
    this.retryable = retryable;
    this.status = status;
  }
}

function connectionMessage(error, host, port) {
  switch (error?.code) {
    case "ECONNREFUSED":
      return `La stampante ${host}:${port} rifiuta la connessione: porta sbagliata, oppure è occupata da un altro programma.`;
    case "ENOTFOUND":
    case "EAI_AGAIN":
      return `Nome "${host}" non trovato in rete: usa l'indirizzo IP della stampante.`;
    default:
      return `La stampante ${host} non risponde: è accesa e collegata alla rete? L'indirizzo IP è giusto?`;
  }
}

function connectOnce(host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    socket.setNoDelay(true);
    const timer = setTimeout(() => {
      socket.destroy();
      reject(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }));
    }, timeoutMs);
    socket.once("connect", () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once("error", (error) => {
      clearTimeout(timer);
      socket.destroy();
      reject(error);
    });
  });
}

/** A busy printer (another program printing) refuses for a moment: try a few times. */
async function connectPrinter(host, port, tries = CONNECT_TRIES) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      return await connectOnce(host, port, CONNECT_TIMEOUT_MS);
    } catch (error) {
      last = error;
      if (i < tries - 1) await sleep(1_500);
    }
  }
  throw new PrintError(connectionMessage(last, host, port), {
    status: { status: "UNREACHABLE", detail: connectionMessage(last, host, port) },
  });
}

/** Bytes received from the printer, consumed by matchers. */
class Incoming {
  constructor(socket) {
    this.buf = [];
    this.closed = false;
    this.waiters = new Set();
    socket.on("data", (d) => {
      for (const b of d) this.buf.push(b);
      for (const w of [...this.waiters]) w();
    });
    socket.on("error", () => {});
    socket.on("close", () => {
      this.closed = true;
      for (const w of [...this.waiters]) w();
    });
  }

  take(match, timeoutMs) {
    return new Promise((resolve) => {
      let timer = null;
      const finish = (value) => {
        if (timer) clearTimeout(timer);
        this.waiters.delete(attempt);
        resolve(value);
      };
      const attempt = () => {
        const value = match(this.buf);
        if (value !== undefined) finish(value);
        else if (this.closed) finish(null);
      };
      timer = setTimeout(() => finish(null), timeoutMs);
      this.waiters.add(attempt);
      attempt();
    });
  }
}

function write(socket, bytes) {
  return new Promise((resolve, reject) =>
    socket.write(bytes, (error) => (error ? reject(error) : resolve())),
  );
}

function closeSocket(socket) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      socket.destroy();
      resolve();
    }, 2_000);
    socket.once("close", () => {
      clearTimeout(timer);
      resolve();
    });
    socket.end();
  });
}

/** Real-time state, or null when the printer does not answer status requests. */
async function queryStatus(socket, incoming) {
  const ask = async (n) => {
    await write(socket, DLE_EOT(n));
    return incoming.take(takeStatusByte, STATUS_TIMEOUT_MS);
  };
  const s1 = await ask(1);
  if (s1 === null) return null;
  const s2 = await ask(2);
  const s4 = await ask(4);
  const s3 = s2 !== null && (s2 & 0x40) !== 0 ? await ask(3) : null;
  return classifyStatus({ s1, s2, s3, s4 });
}

/* ================================================================== transports */

/** Printers that never confirmed a print (model without the function): not asked again. */
const noConfirm = new Set();
/**
 * Printers that never answered a status request: they get no more requests. A printer that does
 * not speak ESC/POS (an office A4 printer by mistake) would print every request as a page.
 */
const noStatus = new Set();

export async function printTcp(printer, bytes, onStatus) {
  const socket = await connectPrinter(printer.host, printer.port);
  const incoming = new Incoming(socket);
  try {
    let before = null;
    if (printer.statusProtocol === "escpos-dle-eot" && !noStatus.has(printer.id)) {
      before = await queryStatus(socket, incoming);
      if (!before) noStatus.add(printer.id);
      if (before) onStatus(before);
      if (before?.blocking) throw new PrintError(before.detail, { status: before });
    }
    await write(socket, bytes);
    let confirmed = false;
    let warning = before?.status === "PAPER_LOW" ? "Carta quasi finita." : null;
    const askConfirm = printer.confirm === "escpos-process-id" && !noConfirm.has(printer.id);
    if (askConfirm) {
      const id = String(randomInt(1000, 10000));
      // GS ( H fn48: the printer answers with this id once everything before it has been printed.
      await write(
        socket,
        Buffer.from([0x1d, 0x28, 0x48, 0x06, 0x00, 0x30, 0x30, ...Buffer.from(id, "ascii")]),
      );
      confirmed = (await incoming.take(processIdMatcher(id), CONFIRM_TIMEOUT_MS)) === true;
    }
    if (!confirmed) {
      // No confirmation: was the paper finished halfway? Otherwise this printer simply does not
      // confirm, and is not asked again (no wait on every ticket).
      const after = before ? await queryStatus(socket, incoming) : null;
      if (after) onStatus(after);
      if (after?.blocking) warning = `${after.detail} Controlla che la comanda sia uscita intera.`;
      else if (askConfirm) noConfirm.add(printer.id);
    }
    return { confirmed, warning };
  } finally {
    await closeSocket(socket);
  }
}

function printWindowsShare(printer, bytes, jobId) {
  const tmp = path.join(os.tmpdir(), `lepalme-stampa-${jobId}.bin`);
  fs.writeFileSync(tmp, bytes);
  const dest = printer.target.startsWith("\\\\") ? printer.target : `\\\\localhost\\${printer.target}`;
  return new Promise((resolve, reject) => {
    execFile(
      "cmd.exe",
      ["/d", "/s", "/c", `"copy /b "${tmp}" "${dest}" >nul"`],
      { windowsVerbatimArguments: true, timeout: 30_000, windowsHide: true },
      (error, _stdout, stderr) => {
        fs.rmSync(tmp, { force: true });
        if (error)
          reject(
            new PrintError(
              `Stampante condivisa "${printer.target}" non raggiungibile: controlla il nome di condivisione in Windows. ${String(stderr || "").trim()}`.trim(),
              { status: { status: "UNREACHABLE", detail: `Condivisione "${printer.target}" non trovata.` } },
            ),
          );
        else resolve({ confirmed: false, warning: null });
      },
    );
  });
}

async function printDevice(printer, bytes) {
  let handle;
  try {
    handle = await fs.promises.open(printer.target, "w");
    await Promise.race([
      handle.write(bytes),
      sleep(30_000).then(() => {
        throw new Error("timeout");
      }),
    ]);
    return { confirmed: false, warning: null };
  } catch (error) {
    throw new PrintError(`Porta ${printer.target} non disponibile (${error.code ?? error.message}).`, {
      status: { status: "UNREACHABLE", detail: `Porta ${printer.target} non disponibile.` },
    });
  } finally {
    await handle?.close().catch(() => {});
  }
}

/* ------------------------------------------------------------------ Epson fiscal printers (RT) */

/** ePOS-Print status bits (the "status" attribute of an fpmate response). */
export function classifyAsb(status) {
  const s = Number(status) || 0;
  if (s & 0x20) return { status: "COVER_OPEN", detail: "Coperchio aperto: chiudilo bene.", blocking: true };
  if (s & 0x80000) return { status: "PAPER_OUT", detail: "Carta finita: metti un rotolo nuovo.", blocking: true };
  if (s & (0x400 | 0x800 | 0x2000 | 0x4000))
    return { status: "ERROR", detail: "Errore della stampante: spegnila e riaccendila.", blocking: true };
  if (s & 0x8) return { status: "OFFLINE", detail: "Stampante non pronta (offline).", blocking: true };
  if (s & 0x1) return { status: "OFFLINE", detail: "La stampante non risponde.", blocking: true };
  if (s & 0x20000)
    return { status: "PAPER_LOW", detail: "Carta quasi finita: prepara un rotolo nuovo.", blocking: false };
  return { status: "ONLINE", detail: null, blocking: false };
}

/** Parses `<response success="…" code="…" status="…">`. */
export function parseFpMateResponse(xml) {
  const tag = /<response\b[^>]*>/i.exec(String(xml))?.[0] ?? "";
  const read = (name) => new RegExp(`${name}="([^"]*)"`, "i").exec(tag)?.[1] ?? "";
  return { found: !!tag, success: read("success") === "true", code: read("code"), status: read("status") };
}

function fpMateError(code, status) {
  const c = String(code || "");
  const state = classifyAsb(status);
  if (/COVER/i.test(c)) return new PrintError("Coperchio aperto: chiudilo bene.", { status: classifyAsb(0x20) });
  if (/EMPTY|PAPER|REC_END/i.test(c))
    return new PrintError("Carta finita: metti un rotolo nuovo.", { status: classifyAsb(0x80000) });
  if (state.blocking) return new PrintError(state.detail, { status: state });
  // Busy with a receipt of the till, or still working: retried in a few seconds.
  return new PrintError(`La stampante fiscale non ha stampato (${c || "occupata"}): riprovo a breve.`);
}

function fpMateUrl(printer) {
  const port = printer.port && printer.port !== 80 ? `:${printer.port}` : "";
  return `http://${printer.host}${port}/cgi-bin/fpmate.cgi?devid=local_printer&timeout=20000`;
}

async function fpMatePost(printer, xml) {
  let res;
  try {
    res = await fetch(fpMateUrl(printer), {
      method: "POST",
      headers: { "Content-Type": "text/xml; charset=utf-8", SOAPAction: '""' },
      body: xml,
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    const message = connectionMessage(error?.cause ?? error, printer.host, printer.port || 80);
    throw new PrintError(message, { status: { status: "UNREACHABLE", detail: message } });
  }
  const text = await res.text();
  const r = parseFpMateResponse(text);
  if (!res.ok || !r.found)
    throw new PrintError(`La stampante fiscale ha risposto in modo inatteso (HTTP ${res.status}).`);
  return r;
}

/** Prints the non-fiscal documents prepared by Le Palme Pub (one per copy). Confirmed by the printer. */
export async function printFpMate(printer, bytes, onStatus) {
  let documents;
  try {
    documents = JSON.parse(Buffer.from(bytes).toString("utf8")).documents;
  } catch {
    throw new PrintError("Comanda non valida per la stampante fiscale.", { retryable: false });
  }
  for (const xml of documents) {
    const r = await fpMatePost(printer, xml);
    if (!r.success) {
      const error = fpMateError(r.code, r.status);
      if (error.status) onStatus(error.status);
      throw error;
    }
    onStatus(classifyAsb(r.status));
  }
  const after = classifyAsb(0);
  return { confirmed: true, warning: after.status === "PAPER_LOW" ? "Carta quasi finita." : null };
}

/** Status of an Epson fiscal printer (read only: nothing is printed). */
async function probeFpMate(printer) {
  try {
    const r = await fpMatePost(
      printer,
      '<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body><printerCommand><queryPrinterStatus operator="1" statusType="1" /></printerCommand></s:Body></s:Envelope>',
    );
    return r.success ? classifyAsb(r.status) : fpMateError(r.code, r.status).status ?? classifyAsb(r.status);
  } catch (error) {
    return error.status ?? { status: "UNREACHABLE", detail: error.message };
  }
}

function printBytes(printer, bytes, jobId, onStatus) {
  if (printer.transport === "tcp") return printTcp(printer, bytes, onStatus);
  if (printer.transport === "fpmate") return printFpMate(printer, bytes, onStatus);
  if (printer.transport === "windows-share") {
    if (process.platform !== "win32")
      throw new PrintError("Le stampanti condivise funzionano solo su Windows.");
    return printWindowsShare(printer, bytes, jobId);
  }
  if (printer.transport === "device") return printDevice(printer, bytes);
  throw new PrintError(
    `Collegamento "${printer.transport}" non supportato da questa versione: aggiorna Le Palme Stampa.`,
    {
      retryable: false,
    },
  );
}

export async function probePrinter(printer) {
  if (printer.transport === "fpmate") return printer.statusProtocol === "none" ? null : probeFpMate(printer);
  if (printer.transport !== "tcp" || printer.statusProtocol === "none") return null;
  let socket;
  try {
    socket = await connectPrinter(printer.host, printer.port, 1);
  } catch (error) {
    return error.status ?? { status: "UNREACHABLE", detail: error.message };
  }
  const reachable = { status: "ONLINE", detail: "Raggiungibile in rete (stato della carta non disponibile)." };
  try {
    // Only a connection for printers that never answered a status request: nothing is sent.
    if (noStatus.has(printer.id)) return reachable;
    const status = await queryStatus(socket, new Incoming(socket));
    if (!status) noStatus.add(printer.id);
    return status ?? reachable;
  } finally {
    await closeSocket(socket);
  }
}

/* ================================================================== network cards (MAC) */

/**
 * "AA-BB-CC-DD-EE-FF", "aa:bb:…" or macOS "0:1b:…" → "aa:bb:cc:dd:ee:ff". Null for an empty,
 * broadcast or multicast card (never a printer).
 */
export function normalizeMac(raw) {
  const parts = String(raw).toLowerCase().split(/[:-]/);
  if (parts.length !== 6 || parts.some((p) => !/^[0-9a-f]{1,2}$/.test(p))) return null;
  const mac = parts.map((p) => p.padStart(2, "0")).join(":");
  if (mac === "00:00:00:00:00:00") return null;
  if (Number.parseInt(parts[0], 16) & 1) return null;
  return mac;
}

/**
 * This computer's address table (IP → network card), from "arp -a" (Windows, macOS) or
 * /proc/net/arp (Linux). A card seen at several addresses is a router answering for others: it is
 * left out, it would match any of them.
 */
export function parseArp(text) {
  const table = new Map();
  const seen = new Map();
  for (const line of String(text).split(/\r?\n/)) {
    const ip = line.match(/(?:^|[\s(])(\d{1,3}(?:\.\d{1,3}){3})(?=[\s)]|$)/);
    const card = line.match(/(?:^|\s)([0-9a-f]{1,2}(?:[:-][0-9a-f]{1,2}){5})(?=\s|$)/i);
    if (!ip || !card) continue;
    const mac = normalizeMac(card[1]);
    if (!mac || table.has(ip[1])) continue;
    table.set(ip[1], mac);
    seen.set(mac, (seen.get(mac) ?? 0) + 1);
  }
  for (const [ip, mac] of table) if (seen.get(mac) > 1) table.delete(ip);
  return table;
}

export async function readArp() {
  if (process.platform === "linux") {
    try {
      return parseArp(fs.readFileSync("/proc/net/arp", "utf8"));
    } catch {
      /* no /proc: use arp */
    }
  }
  const out = await new Promise((resolve) =>
    execFile(
      "arp",
      process.platform === "win32" ? ["-a"] : ["-an"],
      { timeout: 5_000, windowsHide: true },
      (error, stdout) => resolve(error ? "" : String(stdout)),
    ),
  );
  return parseArp(out);
}

/** "192.168.111" for "192.168.111.52": searched first when the printer is not where it was. */
export function blockOf(host) {
  const m = /^(\d{1,3}\.\d{1,3}\.\d{1,3})\.\d{1,3}$/.exec(String(host ?? ""));
  return m ? m[1] : null;
}

/* ================================================================== local journal */

/** Printed tickets (to never print one twice) and results not yet delivered to Le Palme Pub. */
class Store {
  constructor(dir) {
    this.file = path.join(dir, "state.json");
    this.journal = new Map();
    this.outbox = [];
    try {
      const data = JSON.parse(fs.readFileSync(this.file, "utf8"));
      const cutoff = Date.now() - JOURNAL_DAYS * 86_400_000;
      for (const [id, at] of data.journal ?? []) if (at > cutoff) this.journal.set(id, at);
      this.outbox = Array.isArray(data.outbox) ? data.outbox : [];
    } catch {
      /* first start */
    }
  }

  save() {
    const tmp = `${this.file}.tmp`;
    const journal = [...this.journal.entries()].slice(-2000);
    fs.writeFileSync(tmp, JSON.stringify({ journal, outbox: this.outbox }));
    fs.renameSync(tmp, this.file);
  }

  printed(id) {
    return this.journal.has(id);
  }

  /** Result to deliver; for a printed ticket the journal entry is saved in the same write. */
  addResult(result, printed = false) {
    if (printed) this.journal.set(result.jobId, Date.now());
    this.outbox = this.outbox.filter((r) => r.jobId !== result.jobId);
    this.outbox.push(result);
    this.save();
  }

  ack(ids) {
    if (!ids?.length) return;
    const set = new Set(ids);
    const before = this.outbox.length;
    this.outbox = this.outbox.filter((r) => !set.has(r.jobId));
    if (this.outbox.length !== before) this.save();
  }
}

/* ================================================================== service */

export class Service {
  constructor(config, dir) {
    this.config = config;
    this.dir = dir;
    this.store = new Store(dir);
    this.startedAt = new Date().toISOString();
    this.printers = new Map();
    this.statuses = new Map();
    this.queues = new Map();
    this.running = new Set();
    /** Printers printing right now (not probed meanwhile). */
    this.busy = new Set();
    this.mode = "live";
    this.agentName = null;
    this.lastSync = null;
    this.lastError = null;
    this.stopping = false;
    this.flushing = null;
    this.flushTimer = null;
    this.wakeLoop = null;
    /** Network search result not yet delivered to Le Palme Pub. */
    this.discovery = null;
    this.scanning = false;
    /** No new self-update attempt before this time (after a failed one). */
    this.updateRetryAt = 0;
    /** Network card of each printer (printer id → { mac, host }), kept across restarts. */
    this.macFile = path.join(dir, "printers-mac.json");
    this.macs = new Map();
    try {
      for (const [id, v] of Object.entries(JSON.parse(fs.readFileSync(this.macFile, "utf8"))))
        if (v?.mac && v?.host) this.macs.set(id, { mac: v.mac, host: v.host });
    } catch {
      /* first start */
    }
    this.macReports = [];
    this.reportedMacs = new Set();
    this.lastLearn = new Map();
    /** Printers found again at a new address, until Le Palme Pub has them (printer id → move). */
    this.moves = new Map();
    this.unreachableSince = new Map();
    this.lastRecover = new Map();
    this.recovering = new Set();
    /** "Controllo stampanti…": the check asked by the back office is done, to be reported. */
    this.checking = false;
    this.checkDone = false;
    /** Replaceable in tests. */
    this.tools = { scanHosts, readArp };
  }

  async call(body, timeoutMs) {
    const url = new URL(SYNC_PATH, this.config.server);
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${this.config.token}`,
        "Content-Type": "application/json",
        "User-Agent": `lepalme-stampa/${VERSION}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let data = null;
    try {
      data = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    if (!res.ok) {
      const error = new Error(data?.error?.message ?? `Risposta del server ${res.status}`);
      error.httpStatus = res.status;
      error.retryAfter = Number(res.headers.get("retry-after")) || null;
      throw error;
    }
    return data;
  }

  setStatus(printerId, status) {
    const prev = this.statuses.get(printerId);
    const changed = !prev || prev.status !== status.status || prev.detail !== (status.detail ?? null);
    this.statuses.set(printerId, {
      status: status.status,
      detail: status.detail ?? null,
      dirty: changed || prev.dirty,
      at: Date.now(),
    });
    this.afterStatus(printerId, status);
    if (changed) {
      const printer = this.printers.get(printerId);
      log(
        status.status === "ONLINE" ? "INFO" : "WARN",
        `${printer?.name ?? printerId}: ${status.detail ?? "pronta"}`,
      );
      this.flushSoon();
    }
  }

  body(extra) {
    const statuses = [];
    for (const [printerId, s] of this.statuses)
      if (s.dirty && this.printers.has(printerId))
        statuses.push({ printerId, status: s.status, detail: s.detail });
    return {
      agent: {
        version: VERSION,
        hostname: os.hostname().slice(0, 120),
        platform: `${os.type()} ${os.release()} · Node ${process.versions.node}`.slice(0, 80),
        startedAt: this.startedAt,
        scanning: this.scanning || undefined,
        checked: this.checkDone || undefined,
      },
      statuses,
      results: this.store.outbox.slice(0, 100),
      ...(this.discovery ? { discovered: this.discovery } : {}),
      ...(this.macReports.length ? { macs: this.macReports.slice(0, 50) } : {}),
      ...(this.moves.size ? { moved: [...this.moves.values()].slice(0, 20) } : {}),
      ...extra,
    };
  }

  absorb(sent, response) {
    this.store.ack(response.acked);
    if (sent.discovered && this.discovery === sent.discovered) this.discovery = null;
    if (sent.macs) this.macReports = this.macReports.filter((r) => !sent.macs.includes(r));
    if (sent.agent?.checked) this.checkDone = false;
    if (response.scan) void this.searchNetwork();
    if (response.check) void this.runCheck();
    for (const s of sent.statuses) {
      const current = this.statuses.get(s.printerId);
      if (current && current.status === s.status && current.detail === s.detail) current.dirty = false;
    }
    if (Array.isArray(response.printers)) {
      const ids = new Set(response.printers.map((p) => p.id));
      for (const received of response.printers) {
        let p = received;
        const move = this.moves.get(p.id);
        if (move) {
          if (p.host === move.host) this.moves.delete(p.id); // Le Palme Pub has the new address
          else if (p.host === move.from) p = { ...p, host: move.host }; // not yet: keep the one found
          else this.moves.delete(p.id); // changed by hand in the meantime: that one wins
        }
        this.adoptMac(p);
        const before = this.printers.get(p.id);
        this.printers.set(p.id, p);
        // New printer or new address: check it now, so the back office shows its state at once.
        const moved =
          !before ||
          before.host !== p.host ||
          before.port !== p.port ||
          before.target !== p.target ||
          before.transport !== p.transport;
        if (moved) {
          this.statuses.delete(p.id);
          void this.probeOne(p);
        }
      }
      for (const id of [...this.printers.keys()]) if (!ids.has(id)) this.printers.delete(id);
    }
    if (response.agent?.name && response.agent.name !== this.agentName) {
      this.agentName = response.agent.name;
      log("INFO", `Collegato a Le Palme Pub come "${this.agentName}".`);
    }
    this.lastSync = new Date();
    this.lastError = null;
    for (const job of response.jobs ?? []) this.enqueue(job);
    if (response.next?.mode) this.mode = response.next.mode;
    if (response.latestVersion) void this.maybeUpdate(response.latestVersion);
  }

  /** Results are sent right away (not at the next long poll), so the kitchen sees them at once. */
  flushSoon() {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush();
    }, 150);
  }

  async flush() {
    if (this.flushing) return this.flushing;
    const sent = this.body({ claim: false, wait: false });
    if (
      sent.results.length === 0 &&
      sent.statuses.length === 0 &&
      !sent.discovered &&
      !sent.macs &&
      !sent.moved &&
      !sent.agent.checked
    )
      return;
    this.flushing = this.call(sent, SHORT_TIMEOUT_MS)
      .then((res) => {
        this.absorb(sent, { ...res, jobs: [] });
        // Results that arrived while this one was on its way go right after.
        const delivered = new Set(sent.results.map((r) => r.jobId));
        if (this.store.outbox.some((r) => !delivered.has(r.jobId))) this.flushSoon();
      })
      .catch((error) => log("WARN", `Esito non inviato, riprovo: ${error.message}`))
      .finally(() => {
        this.flushing = null;
      });
    return this.flushing;
  }

  enqueue(job) {
    if (this.running.has(job.id)) return;
    this.running.add(job.id);
    const previous = this.queues.get(job.printerId) ?? Promise.resolve();
    const next = previous
      .then(() => this.runJob(job))
      .catch((error) => log("ERROR", `Errore imprevisto: ${error.stack ?? error}`))
      .finally(() => this.running.delete(job.id));
    this.queues.set(job.printerId, next);
  }

  async runJob(job) {
    const printer = this.printers.get(job.printerId);
    const label = job.kind === "TEST" ? "prova di stampa" : `comanda ${job.id.slice(-6)}`;
    let result;
    if (this.store.printed(job.id)) {
      // Printed already, the result had not reached Le Palme Pub: confirm without printing again.
      result = { jobId: job.id, ok: true, duplicate: true };
      log("INFO", `${label}: già stampata, non la ristampo.`);
    } else if (!printer) {
      result = {
        jobId: job.id,
        ok: false,
        retryable: true,
        error: "Stampante non configurata su questo computer.",
      };
    } else {
      this.busy.add(printer.id);
      try {
        const out = await printBytes(printer, Buffer.from(job.data, "base64"), job.id, (s) =>
          this.setStatus(printer.id, s),
        );
        result = { jobId: job.id, ok: true, confirmed: out.confirmed, warning: out.warning ?? null };
        // Journal + result in one atomic write: never "printed" without its result, or vice versa.
        this.store.addResult(result, true);
        if (!this.statuses.has(printer.id) || printer.statusProtocol === "none")
          this.setStatus(printer.id, { status: "ONLINE", detail: null });
        log(
          "INFO",
          `${label} stampata su "${printer.name}"${out.confirmed ? " (confermata dalla stampante)" : ""}.`,
        );
      } catch (error) {
        if (error.status) this.setStatus(printer.id, error.status);
        result = {
          jobId: job.id,
          ok: false,
          retryable: error.retryable !== false,
          error: String(error.message).slice(0, 480),
        };
        log("WARN", `${label} non stampata su "${printer.name}": ${error.message}`);
      } finally {
        this.busy.delete(printer.id);
      }
    }
    if (!result.ok || result.duplicate) this.store.addResult(result);
    this.flushSoon();
  }

  /** Finds the printers on the restaurant network and tells Le Palme Pub (shown in "Aggiungi stampante"). */
  async searchNetwork() {
    if (this.scanning || this.stopping) return;
    this.scanning = true;
    try {
      const printers = await findPrinters(this.config);
      this.discovery = { printers: printers.slice(0, 64) };
      log(
        "INFO",
        printers.length
          ? `Stampanti trovate in rete: ${printers.map((p) => `${p.host}:${p.port}`).join(", ")}`
          : "Nessuna stampante trovata in rete (porta 9100).",
      );
      this.flushSoon();
    } catch (error) {
      log("WARN", `Ricerca stampanti non riuscita: ${error.message}`);
    } finally {
      this.scanning = false;
    }
  }

  async probeOne(printer) {
    if (this.stopping || this.busy.has(printer.id)) return;
    const status = await probePrinter(printer).catch(() => null);
    // A ticket may have started meanwhile: its own reading wins.
    if (status && !this.busy.has(printer.id)) this.setStatus(printer.id, status);
  }

  async probeAll() {
    for (const printer of this.printers.values()) await this.probeOne(printer);
  }

  /* ---------------------------------------------------------------- printers that move */

  afterStatus(printerId, status) {
    const printer = this.printers.get(printerId);
    if (!printer || printer.transport !== "tcp") return;
    if (status.status === "UNREACHABLE") {
      if (!this.unreachableSince.has(printerId)) this.unreachableSince.set(printerId, Date.now());
      return;
    }
    this.unreachableSince.delete(printerId);
    if (status.status !== "UNKNOWN") void this.learnMac(printer);
  }

  saveMacs() {
    try {
      fs.writeFileSync(this.macFile, JSON.stringify(Object.fromEntries(this.macs), null, 2));
    } catch (error) {
      log("WARN", `Schede di rete non salvate: ${error.message}`);
    }
  }

  reportMac(printerId, { mac, host }) {
    const key = `${printerId}|${mac}|${host}`;
    if (this.reportedMacs.has(key)) return;
    this.reportedMacs.add(key);
    this.macReports.push({ printerId, host, mac });
  }

  /** What Le Palme Pub knows (e.g. after a reinstall) and what it is missing. */
  adoptMac(p) {
    if (p.transport !== "tcp") return;
    const local = this.macs.get(p.id);
    if (p.mac && (!local || local.host !== p.host || local.mac !== p.mac)) {
      this.macs.set(p.id, { mac: p.mac, host: p.host });
      this.saveMacs();
    } else if (!p.mac && local && local.host === p.host) {
      this.reportMac(p.id, local);
    }
  }

  /** Reads the printer's network card from the address table, right after it answered. */
  async learnMac(printer) {
    const known = this.macs.get(printer.id);
    if (known && known.host === printer.host) return;
    if (Date.now() - (this.lastLearn.get(printer.id) ?? 0) < LEARN_EVERY_MS) return;
    this.lastLearn.set(printer.id, Date.now());
    const mac = (await this.tools.readArp().catch(() => new Map())).get(printer.host);
    if (!mac || this.printers.get(printer.id)?.host !== printer.host) return;
    this.macs.set(printer.id, { mac, host: printer.host });
    this.saveMacs();
    this.reportMac(printer.id, { mac, host: printer.host });
    log("INFO", `${printer.name}: scheda di rete ${mac} (serve a ritrovarla se cambia indirizzo).`);
    this.flushSoon();
  }

  /**
   * The router gave the printer a new address (after a power cut, a new router…): it is found
   * again by its network card and Le Palme Pub is updated, with no one touching anything. Only a
   * connection is opened to the addresses of the network: nothing is sent to other devices.
   */
  async maybeRecover(printer, { asked = false } = {}) {
    if (!printer || printer.transport !== "tcp" || this.stopping) return false;
    const mac = this.macs.get(printer.id)?.mac ?? printer.mac;
    const since = this.unreachableSince.get(printer.id);
    if (!mac || !since || this.recovering.has(printer.id)) return false;
    if (!asked && Date.now() - since < RECOVER_AFTER_MS) return false;
    const every = asked ? RECOVER_ASKED_EVERY_MS : RECOVER_EVERY_MS;
    if (Date.now() - (this.lastRecover.get(printer.id) ?? 0) < every) return false;
    this.recovering.add(printer.id);
    this.lastRecover.set(printer.id, Date.now());
    try {
      const own = blockOf(printer.host);
      const others = localSubnets().filter((b) => b !== own);
      let hit = null;
      for (const blocks of [own ? [own] : [], others.slice(0, 8)]) {
        if (blocks.length === 0) continue;
        const hosts = blocks.flatMap((b) => Array.from({ length: 254 }, (_, i) => `${b}.${i + 1}`));
        const open = await this.tools.scanHosts(hosts, [printer.port]);
        const table = await this.tools.readArp();
        hit = open.find((o) => table.get(o.host) === mac) ?? null;
        if (hit) break;
      }
      if (!hit) {
        log("WARN", `${printer.name}: non risponde e non è in rete con la sua scheda (${mac}). È accesa e collegata?`);
        return false;
      }
      const current = this.printers.get(printer.id);
      if (!current || hit.host === current.host) return false;
      const from = current.host;
      const moved = { ...current, host: hit.host };
      this.printers.set(printer.id, moved);
      this.moves.set(printer.id, { printerId: printer.id, from, host: hit.host, mac });
      this.macs.set(printer.id, { mac, host: hit.host });
      this.saveMacs();
      this.unreachableSince.delete(printer.id);
      this.statuses.delete(printer.id);
      log("INFO", `${printer.name}: ha cambiato indirizzo (${from} → ${hit.host}), ritrovata dalla scheda di rete. Aggiorno Le Palme Pub.`);
      await this.probeOne(moved);
      this.flushSoon();
      return true;
    } catch (error) {
      log("WARN", `Ricerca di ${printer.name} in rete non riuscita: ${error.message}`);
      return false;
    } finally {
      this.recovering.delete(printer.id);
    }
  }

  /** For printers not asked for their state: does a connection open? Nothing is sent. */
  async reachability(printer) {
    if (printer.transport !== "tcp") return null;
    try {
      await closeSocket(await connectOnce(printer.host, printer.port, CONNECT_TIMEOUT_MS));
      return { status: "ONLINE", detail: null };
    } catch (error) {
      return { status: "UNREACHABLE", detail: connectionMessage(error, printer.host, printer.port) };
    }
  }

  /** "Controllo stampanti…" (the back office has just been opened): every printer, now. */
  async runCheck() {
    if (this.checking || this.stopping) return;
    this.checking = true;
    try {
      for (const printer of [...this.printers.values()]) {
        if (this.busy.has(printer.id)) continue;
        const status = (await probePrinter(printer).catch(() => null)) ?? (await this.reachability(printer));
        if (!status || this.busy.has(printer.id)) continue;
        this.setStatus(printer.id, status);
        if (status.status === "UNREACHABLE") await this.maybeRecover(this.printers.get(printer.id), { asked: true });
      }
      for (const s of this.statuses.values()) s.dirty = true;
      this.checkDone = true;
      log("INFO", "Controllo delle stampanti chiesto dal gestionale: fatto.");
      await this.flush();
    } finally {
      this.checking = false;
    }
  }

  async syncLoop() {
    let failures = 0;
    let quickEmptyStreak = 0;
    while (!this.stopping) {
      if (this.mode === "standby") await this.probeAll();
      // The first call never waits: printers and waiting tickets arrive at once.
      const first = this.lastSync === null;
      const sent = this.body({ claim: true, wait: this.mode === "live" && !first });
      const startedCall = Date.now();
      let response;
      try {
        response = await this.call(sent, sent.wait ? LONG_POLL_TIMEOUT_MS : SHORT_TIMEOUT_MS);
      } catch (error) {
        failures++;
        this.lastError = error.message;
        let delay = Math.min(60_000, 2_000 * 2 ** Math.min(failures, 5)) + randomInt(0, 1_000);
        if (error.httpStatus === 401) {
          delay = 5 * 60_000;
          log("ERROR", `${error.message} Crea una nuova chiave dal gestionale (Stampanti) e reinstalla.`);
        } else if (error.retryAfter) {
          delay = error.retryAfter * 1000;
        } else if (failures === 1 || failures % 10 === 0) {
          log(
            "WARN",
            `Le Palme Pub non raggiungibile (${error.message}): riprovo. Le stampe in attesa non si perdono.`,
          );
        }
        await this.pause(delay);
        continue;
      }
      if (failures > 0) log("INFO", "Di nuovo collegato a Le Palme Pub.");
      failures = 0;
      this.absorb(sent, response);
      // Just installed: look for the printers on the network right away.
      if (first) void this.searchNetwork();
      let delay = response.next?.delayMs ?? 0;
      // Never ask again and again without a pause: one quick empty answer can be a wake-up (search,
      // new printer), two in a row mean there is nothing to wait for.
      const quickEmpty =
        !response.jobs?.length &&
        (response.waited === undefined ? Date.now() - startedCall < 1_500 : !response.waited) &&
        !sent.discovered &&
        !response.scan;
      quickEmptyStreak = quickEmpty ? quickEmptyStreak + 1 : 0;
      if (quickEmptyStreak >= 2) delay = Math.max(delay, 3_000);
      if (delay > 0) await this.pause(delay);
    }
  }

  pause(ms) {
    return new Promise((resolve) => {
      const timer = setTimeout(done, ms);
      function done() {
        clearTimeout(timer);
        resolve();
      }
      this.wakeLoop = done;
    }).finally(() => {
      this.wakeLoop = null;
    });
  }

  async probeLoop() {
    let lastFull = Date.now();
    while (!this.stopping) {
      await sleep(PROBE_BLOCKED_EVERY_MS);
      // Paper changed, cover closed, printer back on: noticed within seconds, so the waiting
      // tickets come out right away.
      for (const printer of [...this.printers.values()])
        if (BLOCKED.has(this.statuses.get(printer.id)?.status)) {
          await this.probeOne(printer).catch(() => {});
          // Silent for a while: maybe the router gave it a new address.
          if (this.statuses.get(printer.id)?.status === "UNREACHABLE") void this.maybeRecover(printer);
        }
      if (this.mode === "live" && Date.now() - lastFull >= PROBE_EVERY_MS) {
        lastFull = Date.now();
        await this.probeAll().catch(() => {});
      }
    }
  }

  async maybeUpdate(latest) {
    if (this.updating || this.config.autoUpdate === false || !isNewer(latest, VERSION)) return;
    if (Date.now() < this.updateRetryAt) return;
    // Only an installed copy updates itself (never a copy run from elsewhere).
    if (path.resolve(path.dirname(SCRIPT)) !== path.resolve(this.dir)) return;
    this.updating = true;
    // The new copy keeps the .mjs extension: "node --check" refuses files it cannot classify
    // (versions up to 1.2.0 wrote "lepalme-stampa.mjs.new" and could never update).
    const next = path.join(path.dirname(SCRIPT), "lepalme-stampa.next.mjs");
    try {
      const url = new URL(`/stampa/${SCRIPT_NAME}`, this.config.server);
      const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`download ${res.status}`);
      const code = await res.text();
      if (!code.includes(`export const VERSION = "${latest}"`)) throw new Error("versione inattesa");
      fs.writeFileSync(next, code);
      await new Promise((resolve, reject) =>
        execFile(process.execPath, ["--check", next], (error) => (error ? reject(error) : resolve())),
      );
      fs.copyFileSync(SCRIPT, `${SCRIPT}.prev`);
      fs.renameSync(next, SCRIPT);
      log("INFO", `Aggiornato alla versione ${latest}: riavvio.`);
      await this.stop();
      process.exit(EXIT_UPDATED);
    } catch (error) {
      const reason = String(error.message).split(/\r?\n/)[0];
      log("WARN", `Aggiornamento non riuscito (${reason}): continuo con la versione ${VERSION}, riprovo tra qualche ora.`);
      fs.rmSync(next, { force: true });
      this.updateRetryAt = Date.now() + UPDATE_RETRY_MS;
      this.updating = false;
    }
  }

  statusPage() {
    const printers = [...this.printers.values()].map((p) => ({
      nome: p.name,
      collegamento: p.transport === "tcp" ? `${p.host}:${p.port}` : p.target,
      stato: this.statuses.get(p.id)?.status ?? "UNKNOWN",
      dettaglio: this.statuses.get(p.id)?.detail ?? null,
      scheda: this.macs.get(p.id)?.mac ?? null,
    }));
    return {
      versione: VERSION,
      computer: this.agentName,
      server: this.config.server,
      modalita: this.mode === "live" ? "attivo" : "in attesa (locale chiuso)",
      ultimoContatto: this.lastSync?.toISOString() ?? null,
      ultimoErrore: this.lastError,
      esitiDaInviare: this.store.outbox.length,
      inStampa: this.running.size,
      stampanti: printers,
    };
  }

  startStatusServer() {
    const port = Number(this.config.statusPort) || DEFAULT_STATUS_PORT;
    const server = http.createServer((req, res) => {
      const data = this.statusPage();
      if (req.url?.startsWith("/stato.json")) {
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify(data, null, 2));
        return;
      }
      const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
      const rows = data.stampanti
        .map(
          (p) =>
            `<tr><td>${esc(p.nome)}</td><td>${esc(p.collegamento)}${p.scheda ? `<br><small>${esc(p.scheda)}</small>` : ""}</td><td><b>${esc(p.stato)}</b></td><td>${esc(p.dettaglio)}</td></tr>`,
        )
        .join("");
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="10">
<title>Le Palme Stampa</title><body style="font:15px system-ui;margin:24px;max-width:860px">
<h1>Le Palme Stampa ${esc(data.versione)}</h1>
<p>Computer: <b>${esc(data.computer ?? "in collegamento…")}</b> · ${esc(data.modalita)}</p>
<p>Ultimo contatto con Le Palme Pub: ${esc(data.ultimoContatto ?? "mai")}${data.ultimoErrore ? ` · <span style="color:#b00">${esc(data.ultimoErrore)}</span>` : ""}</p>
<table border="1" cellpadding="8" style="border-collapse:collapse;width:100%"><tr><th>Stampante</th><th>Collegamento</th><th>Stato</th><th>Dettaglio</th></tr>${rows || '<tr><td colspan="4">Nessuna stampante assegnata a questo computer nel gestionale.</td></tr>'}</table>
<p style="color:#666">Esiti da inviare: ${data.esitiDaInviare} · In stampa: ${data.inStampa} · Pagina aggiornata ogni 10 secondi.</p>`);
    });
    return new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => resolve(server));
    });
  }

  async start() {
    try {
      this.httpServer = await this.startStatusServer();
    } catch (error) {
      if (error.code === "EADDRINUSE") {
        log("WARN", "Le Palme Stampa è già in esecuzione su questo computer.");
        process.exit(EXIT_ALREADY_RUNNING);
      }
      log("WARN", `Pagina di stato non disponibile (${error.message}).`);
    }
    log("INFO", `Le Palme Stampa ${VERSION} avviato. Server: ${this.config.server}. Cartella: ${this.dir}.`);
    log("INFO", `Stato: http://localhost:${Number(this.config.statusPort) || DEFAULT_STATUS_PORT}`);
    void this.probeLoop();
    await this.syncLoop();
  }

  async stop() {
    this.stopping = true;
    this.wakeLoop?.();
    const pending = [...this.queues.values()];
    await Promise.race([Promise.allSettled(pending), sleep(10_000)]);
    await this.flush().catch(() => {});
    this.httpServer?.close();
  }
}

export function isNewer(candidate, current) {
  const a = String(candidate).split(".").map(Number);
  const b = String(current).split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] || 0) > (b[i] || 0)) return true;
    if ((a[i] || 0) < (b[i] || 0)) return false;
  }
  return false;
}

/* ================================================================== supervisor */

/**
 * Keeps the service running: restarts it if it stops, applies self-updates, and goes back to the
 * previous version if a new one keeps crashing.
 */
async function supervise() {
  let quickCrashes = 0;
  let alreadyRunning = 0;
  let stopping = false;
  let child = null;
  const stop = () => {
    stopping = true;
    child?.kill("SIGTERM");
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  while (!stopping) {
    const started = Date.now();
    child = spawn(process.execPath, [SCRIPT, "servizio"], {
      stdio: "inherit",
      windowsHide: true,
      env: { ...process.env, LEPALME_STAMPA_SUPERVISOR: String(process.pid) },
    });
    const code = await new Promise((resolve) => child.once("exit", (c) => resolve(c ?? 0)));
    if (stopping) break;
    if (code === EXIT_ALREADY_RUNNING) {
      // Right after a reinstall the previous copy may still be closing: wait a little for it.
      if (++alreadyRunning > 6) {
        console.error("Le Palme Stampa è già in esecuzione: chiudo questa copia.");
        process.exit(0);
      }
      await sleep(5_000);
      continue;
    }
    alreadyRunning = 0;
    if (code === EXIT_UPDATED) {
      quickCrashes = 0;
      continue;
    }
    quickCrashes = Date.now() - started < 60_000 ? quickCrashes + 1 : 0;
    const previous = `${SCRIPT}.prev`;
    if (quickCrashes >= 3 && fs.existsSync(previous)) {
      console.error("La nuova versione non parte: torno alla versione precedente.");
      fs.copyFileSync(previous, SCRIPT);
      fs.rmSync(previous, { force: true });
      quickCrashes = 0;
    }
    await sleep(Math.min(60_000, 3_000 * 2 ** Math.min(quickCrashes, 4)));
  }
}

/* ================================================================== install / uninstall */

function run(cmd, args, options = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, ...options }, (error, stdout, stderr) =>
      resolve({ ok: !error, stdout: String(stdout), stderr: String(stderr), error }),
    );
  });
}

function xmlEscape(s) {
  return s.replace(
    /[<>&'"]/g,
    (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c],
  );
}

/** Double-click helpers in the installation folder (no command line needed). */
function writeShortcuts(dir, script) {
  const crlf = (lines) => lines.join("\r\n") + "\r\n";
  try {
    fs.writeFileSync(
      path.join(dir, "Cerca stampanti.cmd"),
      crlf(["@echo off", `"${process.execPath}" "${script}" cerca`, "pause"]),
    );
    fs.writeFileSync(
      path.join(dir, "Stato stampanti.url"),
      crlf(["[InternetShortcut]", `URL=http://localhost:${DEFAULT_STATUS_PORT}/`]),
    );
  } catch {
    /* helpers only */
  }
}

async function installWindows(dir, script) {
  const xml = `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Le Palme Stampa: stampa automatica delle comande Le Palme Pub.</Description></RegistrationInfo>
  <Triggers><BootTrigger><Enabled>true</Enabled><Delay>PT20S</Delay></BootTrigger></Triggers>
  <Principals><Principal id="Author"><UserId>S-1-5-18</UserId><RunLevel>HighestAvailable</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>false</RunOnlyIfNetworkAvailable>
    <IdleSettings><StopOnIdleEnd>false</StopOnIdleEnd><RestartOnIdle>false</RestartOnIdle></IdleSettings>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <RunOnlyIfIdle>false</RunOnlyIfIdle>
    <WakeToRun>false</WakeToRun>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>5</Priority>
    <RestartOnFailure><Interval>PT1M</Interval><Count>999</Count></RestartOnFailure>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${xmlEscape(process.execPath)}</Command>
      <Arguments>"${xmlEscape(script)}" avvia</Arguments>
      <WorkingDirectory>${xmlEscape(dir)}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>`;
  const file = path.join(dir, "attivita.xml");
  fs.writeFileSync(file, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(xml, "utf16le")]));
  await run("schtasks", ["/End", "/TN", TASK_NAME]);
  const created = await run("schtasks", ["/Create", "/TN", TASK_NAME, "/XML", file, "/F"]);
  fs.rmSync(file, { force: true });
  if (!created.ok) {
    throw new Error(
      `Impossibile creare l'avvio automatico (${created.stderr.trim() || created.error?.message}). ` +
        "Apri il Prompt dei comandi come amministratore e ripeti l'installazione.",
    );
  }
  const started = await run("schtasks", ["/Run", "/TN", TASK_NAME]);
  if (!started.ok) throw new Error(`Avvio non riuscito: ${started.stderr.trim()}`);
  // The computer is only the bridge to the printers (the staff works from phones), switched off at
  // night and on again before service:
  // - plugged in, it never goes to sleep, or the comande would wait until someone wakes it (the
  //   screen may still turn off);
  // - "Avvio rapido" (Fast Startup) is turned off: with it, switching off is really a hibernation
  //   and the next switch-on is not a boot, so the start-at-boot of the service would not fire.
  const awake = await Promise.all([
    run("powercfg", ["/change", "standby-timeout-ac", "0"]),
    run("powercfg", ["/change", "hibernate-timeout-ac", "0"]),
    run("reg", [
      "add",
      "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Power",
      "/v",
      "HiberbootEnabled",
      "/t",
      "REG_DWORD",
      "/d",
      "0",
      "/f",
    ]),
  ]);
  if (awake.every((r) => r.ok))
    log("INFO", "Sospensione e avvio rapido disattivati: il servizio parte a ogni accensione.");
  else
    log(
      "WARN",
      "Non sono riuscito a disattivare sospensione e avvio rapido: impostali da Impostazioni → Alimentazione.",
    );
}

async function installLinux(dir, script) {
  const unit = `[Unit]
Description=Le Palme Stampa (stampa automatica delle comande)
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=${process.execPath} ${script} avvia
WorkingDirectory=${dir}
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
`;
  fs.writeFileSync(`/etc/systemd/system/${SYSTEMD_UNIT}.service`, unit);
  for (const args of [["daemon-reload"], ["enable", SYSTEMD_UNIT], ["restart", SYSTEMD_UNIT]]) {
    const r = await run("systemctl", args);
    if (!r.ok) throw new Error(`systemctl ${args.join(" ")}: ${r.stderr.trim()}`);
  }
}

function argValue(args, ...names) {
  for (const name of names) {
    const i = args.indexOf(name);
    if (i >= 0 && args[i + 1]) return args[i + 1];
    const eq = args.find((a) => a.startsWith(`${name}=`));
    if (eq) return eq.slice(name.length + 1);
  }
  return null;
}

async function install(args) {
  const server = argValue(args, "--server");
  const token = argValue(args, "--chiave", "--token");
  if (!server || !token) {
    console.error("Uso: node lepalme-stampa.mjs installa --server https://… --chiave dps_…");
    process.exit(2);
  }
  const url = new URL(server);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !local) throw new Error("Il server deve iniziare con https://");
  if (!token.startsWith("dps_"))
    throw new Error("La chiave deve iniziare con dps_ (copiala dal gestionale).");

  console.log("Verifico il collegamento con Le Palme Pub…");
  const probe = new Service({ server: url.origin, token }, os.tmpdir());
  const res = await probe.call({ agent: { version: VERSION }, claim: false, wait: false }, SHORT_TIMEOUT_MS);
  console.log(`OK: collegato come "${res.agent?.name ?? "computer di stampa"}".`);

  const dir = defaultDir();
  fs.mkdirSync(path.join(dir, "logs"), { recursive: true });
  const script = path.join(dir, SCRIPT_NAME);
  if (path.resolve(SCRIPT) !== path.resolve(script)) fs.copyFileSync(SCRIPT, script);
  const configFile = path.join(dir, "config.json");
  const previous = fs.existsSync(configFile) ? JSON.parse(fs.readFileSync(configFile, "utf8")) : {};
  fs.writeFileSync(configFile, JSON.stringify({ ...previous, server: url.origin, token }, null, 2), {
    mode: 0o600,
  });

  if (process.platform === "win32") writeShortcuts(dir, script);
  if (args.includes("--senza-avvio-automatico")) {
    console.log(`Installato in ${dir} (senza avvio automatico): avvia con  node "${script}" avvia`);
    return;
  }
  if (process.platform === "win32") await installWindows(dir, script);
  else if (process.platform === "linux") await installLinux(dir, script);
  else {
    console.log(`Avvio automatico non configurabile qui: avvia con  node "${script}" avvia`);
    return;
  }
  console.log("");
  console.log("Installato e avviato. Le Palme Stampa partirà da solo a ogni accensione del computer.");
  console.log(`Cartella: ${dir}`);
  console.log(`Stato delle stampanti: http://localhost:${DEFAULT_STATUS_PORT}`);
  console.log("Ora torna nel gestionale (Stampanti) e premi «Stampa di prova».");
}

async function uninstall() {
  if (process.platform === "win32") {
    await run("schtasks", ["/End", "/TN", TASK_NAME]);
    const r = await run("schtasks", ["/Delete", "/TN", TASK_NAME, "/F"]);
    console.log(r.ok ? "Avvio automatico rimosso." : `Nessuna attività da rimuovere (${r.stderr.trim()}).`);
  } else if (process.platform === "linux") {
    await run("systemctl", ["disable", "--now", SYSTEMD_UNIT]);
    fs.rmSync(`/etc/systemd/system/${SYSTEMD_UNIT}.service`, { force: true });
    await run("systemctl", ["daemon-reload"]);
    console.log("Servizio rimosso.");
  }
  console.log(`I file restano in ${defaultDir()} (puoi cancellare la cartella).`);
}

/* ================================================================== diagnostics */

const CP858 = {
  à: 0x85,
  è: 0x8a,
  é: 0x82,
  ì: 0x8d,
  ò: 0x95,
  ù: 0x97,
  À: 0xb7,
  È: 0xd4,
  É: 0x90,
  Ì: 0xde,
  Ò: 0xe3,
  Ù: 0xeb,
  "€": 0xd5,
};

function textBytes(text) {
  const out = [];
  for (const ch of text) {
    if (CP858[ch]) out.push(CP858[ch]);
    else {
      const plain = ch.normalize("NFD").replace(/\p{Mark}/gu, "");
      for (const c of plain) out.push(c.charCodeAt(0) < 0x7f ? c.charCodeAt(0) : 0x3f);
    }
  }
  return out;
}

export function localTestPage(host, port) {
  const ESC = 0x1b;
  const GS = 0x1d;
  const line = (text, { center = false, big = false, bold = false } = {}) => [
    ESC,
    0x61,
    center ? 1 : 0,
    ESC,
    0x45,
    bold ? 1 : 0,
    GS,
    0x21,
    big ? 0x11 : 0,
    ...textBytes(text),
    0x0a,
  ];
  return Buffer.from([
    ESC,
    0x40,
    ESC,
    0x74,
    19,
    ...line("Le Palme Pub", { center: true, big: true, bold: true }),
    ...line("Prova dal computer", { center: true, bold: true }),
    ...line(""),
    ...line(`Stampante: ${host}:${port}`),
    ...line(`Computer: ${os.hostname()}`),
    ...line(`Data: ${new Date().toLocaleString("it-IT")}`),
    ...line("Accenti: à è é ì ò ù €"),
    ...line(""),
    ...line("Il computer raggiunge la stampante.", { center: true }),
    ...line("Ora collegala nel gestionale Le Palme Pub.", { center: true }),
    ESC,
    0x61,
    0,
    GS,
    0x21,
    0,
    ESC,
    0x45,
    0,
    GS,
    0x56,
    0x42,
    0x00,
  ]);
}

async function diagnoseStatus(host, port) {
  const status = await probePrinter({
    id: "diag",
    host,
    port,
    transport: "tcp",
    statusProtocol: "escpos-dle-eot",
  });
  console.log(`${host}:${port} → ${status.status}${status.detail ? ` · ${status.detail}` : ""}`);
}

async function diagnosePrint(host, port) {
  const out = await printTcp(
    {
      id: "diag",
      host,
      port,
      transport: "tcp",
      statusProtocol: "escpos-dle-eot",
      confirm: "escpos-process-id",
    },
    localTestPage(host, port),
    (s) => console.log(`Stato: ${s.status}${s.detail ? ` · ${s.detail}` : ""}`),
  );
  console.log(
    out.confirmed
      ? "Stampata: la stampante ha confermato."
      : `Inviata alla stampante${out.warning ? ` (${out.warning})` : ""}: controlla che sia uscita.`,
  );
}

/**
 * The "a.b.c" blocks of a private network, from its address and mask: a /21 network
 * (255.255.248.0, 192.168.104.0–192.168.111.255) is 8 blocks. At most /21 (2,032 addresses).
 */
export function networkBlocks(address, netmask) {
  const [x, y] = address.split(".").map(Number);
  const lan = x === 10 || (x === 192 && y === 168) || (x === 172 && y >= 16 && y <= 31);
  if (!lan) return [];
  const prefix = String(netmask || "255.255.255.0")
    .split(".")
    .reduce((n, part) => n + (Number(part) >>> 0).toString(2).replace(/0/g, "").length, 0);
  const bits = Math.max(0, Math.min(3, 24 - Math.max(21, Math.min(24, prefix))));
  const [a, b, c] = address.split(".").map(Number);
  const first = c - (c % 2 ** bits);
  return Array.from({ length: 2 ** bits }, (_, i) => `${a}.${b}.${first + i}`);
}

/** Private networks of this computer (192.168.x, 10.x, 172.16–31.x), as "a.b.c" prefixes. */
export function localSubnets() {
  const subnets = new Set();
  for (const list of Object.values(os.networkInterfaces()))
    for (const a of list ?? []) {
      if (a.family !== "IPv4" && a.family !== 4) continue;
      if (a.internal) continue;
      for (const block of networkBlocks(a.address, a.netmask)) subnets.add(block);
    }
  return [...subnets].slice(0, 16);
}

/**
 * Hosts with the printer port open. Only a connection is opened and closed: nothing is sent, so
 * other devices (office printers too) are never disturbed.
 */
export async function scanHosts(hosts, ports = [9100], timeoutMs = 900) {
  const targets = hosts.flatMap((host) => ports.map((port) => ({ host, port })));
  const found = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(64, targets.length) }, async () => {
      while (next < targets.length) {
        const t = targets[next++];
        try {
          const socket = await connectOnce(t.host, t.port, timeoutMs);
          await closeSocket(socket);
          found.push(t);
        } catch {
          /* nothing there */
        }
      }
    }),
  );
  const ip = (h) => h.split(".").reduce((n, x) => n * 256 + Number(x), 0);
  return found.sort((a, b) => ip(a.host) - ip(b.host) || a.port - b.port);
}

/** Targets: the configured ones ("192.168.1" = whole network, or single addresses), else this computer's networks. */
function scanTargets(config = {}) {
  const items = Array.isArray(config.scanTargets) && config.scanTargets.length ? config.scanTargets : localSubnets();
  return items.flatMap((t) => (/^\d+\.\d+\.\d+$/.test(t) ? Array.from({ length: 254 }, (_, i) => `${t}.${i + 1}`) : [t]));
}

/** Epson fiscal printer (RT)? It answers on fpmate.cgi (a read-only check: nothing is printed). */
async function isFpMate(host) {
  try {
    const res = await fetch(`http://${host}/cgi-bin/fpmate.cgi`, { signal: AbortSignal.timeout(3_000) });
    await res.body?.cancel();
    return res.status === 200;
  } catch {
    return false;
  }
}

export async function findPrinters(config = {}) {
  const ports = Array.isArray(config.scanPorts) && config.scanPorts.length ? config.scanPorts : [9100];
  const found = await scanHosts(scanTargets(config), ports);
  // Fiscal printers are driven with non-fiscal documents over HTTP, never with raw data on 9100.
  return Promise.all(
    found.map(async (f) =>
      (await isFpMate(f.host)) ? { host: f.host, port: 80, kind: "fpmate" } : { ...f, kind: "escpos" },
    ),
  );
}

/** Looks for printers on the local networks (port 9100 open). */
async function scan(port = 9100) {
  const subnets = localSubnets();
  if (subnets.length === 0) {
    console.log("Nessuna rete locale trovata: il computer è collegato?");
    return;
  }
  console.log(`Cerco stampanti in ${subnets[0]}.x … ${subnets[subnets.length - 1]}.x (porta ${port})…`);
  const found = await findPrinters({ scanPorts: [port] });
  if (found.length === 0) console.log("  nessuna stampante trovata.");
  for (const f of found)
    console.log(
      `  ${f.host}${f.kind === "fpmate" ? "  stampante fiscale Epson (RT)" : `:${f.port}  stampante di rete`}`,
    );
  console.log("");
  console.log("Per sapere se è la stampante delle comande:  node lepalme-stampa.mjs stato <IP>");
  console.log("(oppure stampa il foglio di stato: pulsantino sul retro della stampante, premuto 3 secondi).");
}

/* ================================================================== main */

function help() {
  console.log(`Le Palme Stampa ${VERSION}

  installa --server URL --chiave CHIAVE   installa e avvia il servizio (avvio automatico)
  cerca                                   cerca le stampanti nella rete locale
  prova IP [PORTA]                        stampa una prova direttamente (senza Le Palme Pub)
  stato IP [PORTA]                        mostra lo stato della stampante
  avvia                                   avvia il servizio in questa finestra
  disinstalla                             toglie l'avvio automatico
`);
}

async function runService() {
  const dir = dataDir();
  const config = readConfig(dir);
  if (!config) {
    console.error(`Nessuna configurazione in ${dir}: esegui prima "installa" con la chiave del gestionale.`);
    process.exit(2);
  }
  fs.mkdirSync(path.join(dir, "logs"), { recursive: true });
  logFile = path.join(dir, "logs", "lepalme-stampa.log");
  // Left behind by the failed self-updates of versions up to 1.2.0.
  fs.rmSync(`${SCRIPT}.new`, { force: true });
  const service = new Service(config, dir);
  const stop = async () => {
    log("INFO", "Arresto…");
    await service.stop();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  process.on("unhandledRejection", (error) => log("ERROR", `Errore imprevisto: ${error?.stack ?? error}`));
  // Started by the supervisor: if it is stopped (Windows ends the task), stop too, never orphaned.
  const supervisor = Number(process.env.LEPALME_STAMPA_SUPERVISOR);
  if (supervisor) {
    setInterval(() => {
      try {
        process.kill(supervisor, 0);
      } catch {
        void stop();
      }
    }, 3_000).unref();
  }
  await service.start();
}

async function main(argv) {
  const [command = "avvia", ...args] = argv;
  const major = Number(process.versions.node.split(".")[0]);
  if (major < 18) {
    console.error(
      `Serve Node.js 18 o successivo (installato: ${process.versions.node}). Scaricalo da https://nodejs.org`,
    );
    process.exit(2);
  }
  switch (command) {
    case "installa":
    case "install":
      return install(args);
    case "disinstalla":
    case "uninstall":
      return uninstall();
    case "avvia":
    case "start":
      return supervise();
    case "servizio":
      return runService();
    case "prova":
    case "test":
      if (!args[0]) throw new Error("Indica l'indirizzo IP della stampante, es. prova 192.168.1.50");
      return diagnosePrint(args[0], Number(args[1]) || 9100);
    case "stato":
    case "status":
      if (!args[0]) throw new Error("Indica l'indirizzo IP della stampante, es. stato 192.168.1.50");
      return diagnoseStatus(args[0], Number(args[1]) || 9100);
    case "cerca":
    case "scan":
      return scan(Number(args[0]) || 9100);
    case "--versione":
    case "--version":
      console.log(VERSION);
      return;
    default:
      help();
  }
}

function isMain() {
  if (!process.argv[1]) return false;
  try {
    const a = fs.realpathSync(process.argv[1]);
    const b = fs.realpathSync(SCRIPT);
    return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
}

if (isMain()) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof PrintError || error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
