"use client";

import type {
  PrintAgentDTO,
  PrintAgentKeyDTO,
  PrinterDTO,
  PrinterStatus,
  PrintingOverviewDTO,
  PrintJobDTO,
} from "@lepalme/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  CircleCheck,
  Copy,
  Download,
  Eye,
  KeyRound,
  Laptop,
  Loader2,
  Pencil,
  Plus,
  Printer,
  RotateCw,
  Search,
  Trash2,
  TriangleAlert,
  X,
} from "lucide-react";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toaster";
import { ApiError, api } from "@/lib/api";
import { cn } from "@/lib/cn";
import { formatOrderDate } from "@/lib/dates";
import { useRealtime } from "@/lib/realtime";
import { AdminPage, ConfirmDialog, Panel } from "../ui";
import {
  downloadText,
  isWindowsBrowser,
  linuxCommands,
  windowsCommands,
  windowsInstaller,
} from "./installer";
import { PrinterDialog, ROLE_LABEL } from "./printer-dialog";

const key = ["admin", "printing"] as const;

const STATUS: Record<PrinterStatus, { label: string; tone: "success" | "warning" | "danger" | "neutral" }> = {
  ONLINE: { label: "Pronta", tone: "success" },
  PAPER_LOW: { label: "Carta quasi finita", tone: "warning" },
  PAPER_OUT: { label: "Carta finita", tone: "danger" },
  COVER_OPEN: { label: "Coperchio aperto", tone: "danger" },
  OFFLINE: { label: "Non pronta", tone: "danger" },
  ERROR: { label: "Errore", tone: "danger" },
  UNREACHABLE: { label: "Non raggiungibile", tone: "danger" },
  UNKNOWN: { label: "In attesa del primo controllo", tone: "neutral" },
};

const JOB_KIND: Record<PrintJobDTO["kind"], string> = {
  ORDER_AUTO: "Comanda",
  ORDER_REPRINT: "Ristampa",
  ORDER_CANCELLED: "Annullamento",
  TAB_MOVED: "Spostamento",
  ITEMS_REMOVED: "Tolto",
  DAY_CLOSE: "Chiusura",
  TEST: "Prova",
};

const JOB_STATUS: Record<
  PrintJobDTO["status"],
  { label: string; tone: "success" | "warning" | "neutral" | "info" }
> = {
  PENDING: { label: "In attesa", tone: "warning" },
  PRINTING: { label: "In stampa", tone: "info" },
  PRINTED: { label: "Stampata", tone: "success" },
  FAILED: { label: "Non stampata", tone: "warning" },
  CANCELLED: { label: "Annullata", tone: "neutral" },
};

const DOT = {
  success: "bg-success",
  warning: "bg-warning",
  danger: "bg-danger",
  neutral: "bg-fg-subtle",
} as const;

function ago(iso: string | null, now: number): string {
  if (!iso) return "mai";
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 15) return "adesso";
  if (s < 60) return `${s} s fa`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min fa`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h fa`;
  return `${Math.round(h / 24)} g fa`;
}

function useNow(intervalMs = 10_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

function errorMessage(e: unknown) {
  return e instanceof ApiError ? e.message : "Operazione non riuscita.";
}

/* ------------------------------------------------------------------ print computers */

/** "minuto", "5 minuti". */
function everyMinutes(n: number): string {
  return n === 1 ? "minuto" : `${n} minuti`;
}

function AgentState({ agent, standbyMinutes }: { agent: PrintAgentDTO; standbyMinutes: number }) {
  const map = {
    online: { tone: "success", text: "Collegato" },
    standby: { tone: "warning", text: `In attesa: controlla ogni ${everyMinutes(standbyMinutes)}` },
    offline: { tone: "danger", text: "Non risponde" },
    never: { tone: "neutral", text: "Da installare" },
  } as const;
  const s = map[agent.state];
  return (
    <span className="inline-flex items-center gap-1.5 text-body-sm font-semibold">
      <span
        className={cn("size-2.5 rounded-full", DOT[s.tone], agent.state === "online" && "animate-pulse")}
      />
      {s.text}
    </span>
  );
}

function CopyBlock({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="relative">
      <pre className="overflow-x-auto rounded-xl bg-ink-900 p-4 pr-14 text-caption leading-relaxed text-white">
        {text}
      </pre>
      <button
        type="button"
        aria-label={`Copia ${label}`}
        onClick={() => {
          void navigator.clipboard.writeText(text).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1500);
          });
        }}
        className="absolute top-2.5 right-2.5 grid size-9 place-items-center rounded-lg bg-white/10 text-white hover:bg-white/20"
      >
        {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
      </button>
    </div>
  );
}

const INSTALLER_NAME = "Installa Le Palme Stampa.cmd";

function Spinner() {
  return <Loader2 className="size-4 animate-spin" />;
}

function Step({
  done,
  active,
  n,
  title,
  children,
}: {
  done: boolean;
  active: boolean;
  n: number;
  title: string;
  children?: ReactNode;
}) {
  return (
    <li className={cn("flex gap-3", !done && !active && "opacity-50")}>
      <span
        className={cn(
          "mt-0.5 grid size-6 shrink-0 place-items-center rounded-full text-micro font-bold",
          done ? "bg-success text-white" : "bg-ink-900 text-white",
        )}
      >
        {done ? <Check className="size-3.5" /> : n}
      </span>
      <div className="min-w-0 flex-1 text-body-sm">
        <p className="font-semibold">{title}</p>
        {children}
      </div>
    </li>
  );
}

/**
 * Guided installation, live: download → computer connected → printers found on the network →
 * "Aggiungi". Shown right after creating a computer (or renewing its key): the key is in the file.
 */
function InstallDialog({
  created,
  agent,
  scriptPath,
  onClose,
  onAddPrinter,
}: {
  created: PrintAgentKeyDTO | null;
  agent: PrintAgentDTO | null;
  scriptPath: string;
  onClose: () => void;
  onAddPrinter: (agentId: string, host: string, port: number, kind: "escpos" | "fpmate") => void;
}) {
  const qc = useQueryClient();
  const [manual, setManual] = useState(false);
  const scan = useMutation({
    mutationFn: (id: string) => api.admin.printing.scan(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
    onError: (e) => toast.error(errorMessage(e)),
  });
  if (!created) return null;
  const origin = window.location.origin;
  const download = () =>
    downloadText(
      INSTALLER_NAME,
      windowsInstaller(origin, scriptPath, created.token),
      "application/octet-stream",
    );
  const state = agent?.state ?? "never";
  const connected = state === "online" || state === "standby";
  const searching = connected && (agent?.scanning || !agent?.discoveredAt);
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Installa Le Palme Stampa su "${created.agent.name}"`}
      description="Sul computer del locale, collegato alla stessa rete delle stampanti. Non serve installare altro: il file scarica tutto quello che serve."
      size="lg"
      footer={
        <div className="flex justify-end">
          <Button variant={connected ? "primary" : "ghost"} onClick={onClose}>
            {connected ? "Fatto" : "Chiudi"}
          </Button>
        </div>
      }
    >
      <div className="space-y-5 px-5 pb-5 sm:px-6">
        <ol className="space-y-5">
          <Step done={connected} active n={1} title="Apri il file scaricato">
            <p className="mt-0.5 text-fg-muted">
              «{INSTALLER_NAME}», in basso nel browser o nella cartella Download. Se Windows avvisa che il
              file viene da internet scegli «Esegui» (oppure «Ulteriori informazioni» → «Esegui comunque»),
              poi conferma i permessi con «Sì».
            </p>
            <Button size="sm" variant="secondary" className="mt-2" onClick={download}>
              <Download className="size-4" />{" "}
              {isWindowsBrowser() ? "Scarica di nuovo" : "Scarica per Windows"}
            </Button>
          </Step>
          <Step done={connected} active={!connected} n={2} title="Si installa da solo">
            <p className="mt-0.5 text-fg-muted">
              Scarica il motore Node.js dal sito ufficiale e Le Palme Stampa, si collega e da ora parte a ogni
              accensione. Ci vuole circa un minuto.
            </p>
            <p className="mt-2 flex items-center gap-2 font-semibold">
              {connected ? (
                <>
                  <CircleCheck className="size-4 text-success" /> Collegato
                  {agent?.hostname ? (
                    <span className="font-normal text-fg-muted">· {agent.hostname}</span>
                  ) : null}
                </>
              ) : (
                <>
                  <Spinner /> In attesa che il computer si colleghi…
                </>
              )}
            </p>
          </Step>
          <Step done={false} active={connected} n={3} title="Scegli la stampante">
            {!connected ? (
              <p className="mt-0.5 text-fg-muted">
                Appena collegato, il computer cerca le stampanti in rete.
              </p>
            ) : searching ? (
              <p className="mt-1.5 flex items-center gap-2 text-fg-muted">
                <Spinner /> Cerco le stampanti nella rete del locale…
              </p>
            ) : agent && agent.discovered.length > 0 ? (
              <ul className="mt-2 space-y-2">
                {agent.discovered.map((d) => (
                  <li
                    key={`${d.host}:${d.port}`}
                    className="flex items-center gap-3 rounded-xl bg-surface p-3 ring-1 ring-line"
                  >
                    <Printer className="size-5 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold tabular-nums">{d.host}</p>
                      <p className="text-caption text-fg-muted">
                        {d.printerName
                          ? `Già aggiunta come «${d.printerName}»`
                          : d.kind === "fpmate"
                            ? "Stampante fiscale Epson (RT): riceve le comande come documento non fiscale"
                            : `Stampante di rete · porta ${d.port}`}
                      </p>
                    </div>
                    {d.printerName ? null : (
                      <Button size="sm" onClick={() => onAddPrinter(agent.id, d.host, d.port, d.kind)}>
                        <Plus className="size-4" /> Aggiungi
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-0.5 text-fg-muted">
                Nessuna stampante trovata: controlla che sia accesa e col cavo di rete collegato, poi cerca di
                nuovo.
              </p>
            )}
            {connected && agent && !searching ? (
              <Button
                size="sm"
                variant="ghost"
                className="mt-1"
                loading={scan.isPending}
                onClick={() => scan.mutate(agent.id)}
              >
                <RotateCw className="size-4" /> Cerca di nuovo
              </Button>
            ) : null}
          </Step>
        </ol>

        <div className="border-t border-line pt-4">
          <button
            type="button"
            onClick={() => setManual((v) => !v)}
            className="text-body-sm font-semibold text-fg-muted hover:text-fg"
            aria-expanded={manual}
          >
            {manual ? "Nascondi" : "Altri sistemi e installazione manuale"}
          </button>
          {manual ? (
            <div className="mt-3 space-y-4 text-body-sm">
              <div>
                <p className="mb-1.5 font-semibold">Windows, da un Prompt dei comandi come amministratore</p>
                <CopyBlock
                  label="comando Windows"
                  text={windowsCommands(origin, scriptPath, created.token)}
                />
              </div>
              <div>
                <p className="mb-1.5 font-semibold">Linux / Raspberry Pi (serve Node.js 18 o successivo)</p>
                <CopyBlock label="comandi Linux" text={linuxCommands(origin, scriptPath, created.token)} />
              </div>
              <div>
                <p className="mb-1.5 font-semibold">Chiave del computer</p>
                <CopyBlock label="chiave" text={created.token} />
                <p className="mt-1.5 text-caption text-fg-muted">
                  Si vede solo adesso. Se la perdi, crea una chiave nuova con «Rinnova chiave».
                </p>
              </div>
            </div>
          ) : null}
        </div>
      </div>
    </Dialog>
  );
}

function NewAgentDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onCreated: (k: PrintAgentKeyDTO) => void;
}) {
  const qc = useQueryClient();
  const [name, setName] = useState("Computer cassa");
  const create = useMutation({
    mutationFn: () => api.admin.printing.createAgent(name),
    onSuccess: async (k) => {
      await qc.invalidateQueries({ queryKey: key });
      onOpenChange(false);
      onCreated(k);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Collega un computer del locale"
      description="Le Palme Pub è su internet e non vede la rete del ristorante: un computer del locale (anche quello della cassa) fa da ponte verso le stampanti."
      size="md"
      footer={
        <div className="flex justify-end gap-2.5">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Annulla
          </Button>
          <Button
            loading={create.isPending}
            disabled={name.trim().length < 2}
            onClick={() => create.mutate()}
          >
            Crea chiave e istruzioni
          </Button>
        </div>
      }
    >
      <div className="px-5 pb-5 sm:px-6">
        <Field label="Nome del computer" hint="Per riconoscerlo, es. «PC cassa» o «Raspberry cucina».">
          {(p) => <Input {...p} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />}
        </Field>
      </div>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ preview */

function PreviewDialog({ printer, onClose }: { printer: PrinterDTO | null; onClose: () => void }) {
  const preview = useQuery({
    queryKey: ["admin", "printing", "preview", printer?.id],
    queryFn: () => api.admin.printing.preview(printer!.id),
    enabled: !!printer,
  });
  if (!printer) return null;
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={`Anteprima: ${printer.name}`}
      description={
        preview.data?.orderNumber
          ? `Così esce l'ultimo ordine (#${preview.data.orderNumber}) su questa stampante.`
          : "Nessun ordine ancora: ecco la pagina di prova."
      }
      size="md"
    >
      <div className="px-5 pb-6 sm:px-6">
        <div className="mx-auto w-fit rounded-sm bg-white px-4 py-5 text-ink-900 shadow-md ring-1 ring-black/5">
          {preview.isLoading ? (
            <p className="w-[48ch] font-mono text-[11px]">Preparo l&apos;anteprima…</p>
          ) : preview.data?.text ? (
            <pre
              className="font-mono text-[10.5px] leading-[1.35] sm:text-[11.5px]"
              style={{ width: `${preview.data.columns}ch` }}
            >
              {preview.data.text}
            </pre>
          ) : (
            <p className="w-[40ch] font-mono text-[11px]">
              L&apos;ultimo ordine non ha prodotti delle categorie di questa stampante.
            </p>
          )}
        </div>
      </div>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ page */

export function PrintingManager({ initial, timeZone }: { initial: PrintingOverviewDTO; timeZone: string }) {
  const qc = useQueryClient();
  const now = useNow();
  const { data = initial } = useQuery({
    queryKey: key,
    queryFn: ({ signal }) => api.admin.printing.overview(signal),
    initialData: initial,
    initialDataUpdatedAt: 0,
    refetchInterval: 5_000,
  });
  useRealtime(["kitchen"], (e) => {
    if (e.type === "print.updated") void qc.invalidateQueries({ queryKey: key });
  });

  const [printerDialog, setPrinterDialog] = useState<{
    printer: PrinterDTO | null;
    prefill?: { agentId: string; host: string; port: number; kind?: "escpos" | "fpmate" };
  } | null>(null);
  const [newAgent, setNewAgent] = useState(false);
  const [installing, setInstalling] = useState<PrintAgentKeyDTO | null>(null);
  const [preview, setPreview] = useState<PrinterDTO | null>(null);
  const [confirm, setConfirm] = useState<
    | { kind: "printer"; printer: PrinterDTO }
    | { kind: "agent"; agent: PrintAgentDTO }
    | { kind: "key"; agent: PrintAgentDTO }
    | null
  >(null);
  const [renaming, setRenaming] = useState<{ agent: PrintAgentDTO; name: string } | null>(null);

  const refresh = () => qc.invalidateQueries({ queryKey: key });

  /** Key ready: on Windows the installer downloads at once (one file, nothing else to install). */
  const startInstall = (k: PrintAgentKeyDTO) => {
    setInstalling(k);
    if (isWindowsBrowser())
      downloadText(
        INSTALLER_NAME,
        windowsInstaller(window.location.origin, data.agentScriptPath, k.token),
        "application/octet-stream",
      );
  };

  /** "Installa su questo computer": one click from the computer of the restaurant. */
  const quickInstall = useMutation({
    mutationFn: () =>
      api.admin.printing.createAgent(
        data.agents.length ? `PC del locale ${data.agents.length + 1}` : "PC del locale",
      ),
    onSuccess: async (k) => {
      await refresh();
      startInstall(k);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const scan = useMutation({
    mutationFn: (id: string) => api.admin.printing.scan(id),
    onSuccess: () => {
      void refresh();
      toast.success("Cerco le stampanti in rete", { description: "Il risultato arriva tra pochi secondi." });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const test = useMutation({
    mutationFn: (p: PrinterDTO) => api.admin.printing.test(p.id),
    onSuccess: async (_job, p) => {
      await refresh();
      const agent = data.agents.find((a) => a.id === p.agentId);
      toast.success("Prova inviata", {
        description:
          agent?.state === "online"
            ? `Tra pochi secondi esce da ${p.name}.`
            : agent?.state === "standby"
              ? `Il computer è in attesa: la prova esce entro ${data.standbyMinutes === 1 ? "un minuto" : `${data.standbyMinutes} minuti`}.`
              : "Il computer di stampa non risponde: la prova uscirà appena si collega.",
      });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const jobAction = useMutation({
    mutationFn: ({ id, action }: { id: string; action: "retry" | "cancel" }) =>
      api.admin.printing.jobAction(id, action),
    onSuccess: () => refresh(),
    onError: (e) => toast.error(errorMessage(e)),
  });

  const remove = useMutation({
    mutationFn: async () => {
      if (!confirm) return;
      if (confirm.kind === "printer") await api.admin.printing.removePrinter(confirm.printer.id);
      if (confirm.kind === "agent") await api.admin.printing.removeAgent(confirm.agent.id);
      if (confirm.kind === "key") startInstall(await api.admin.printing.renewAgentKey(confirm.agent.id));
    },
    onSuccess: async () => {
      await refresh();
      setConfirm(null);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const rename = useMutation({
    mutationFn: () => api.admin.printing.renameAgent(renaming!.agent.id, renaming!.name),
    onSuccess: async () => {
      await refresh();
      setRenaming(null);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  const hasAgent = data.agents.length > 0;
  const connected = data.agents.some((a) => a.state === "online" || a.state === "standby");
  const hasPrinter = data.printers.length > 0;
  const printedOnce = data.jobs.some((j) => j.status === "PRINTED");
  const categoryName = (id: string) => data.categories.find((c) => c.id === id)?.name ?? "?";

  const steps: { done: boolean; title: string; text: string; action?: ReactNode }[] = [
    {
      done: hasAgent && connected,
      title: "Collega un computer del locale",
      text: hasAgent
        ? "Apri il file scaricato sul computer del locale: si installa e si collega da solo."
        : "Da un computer del locale (anche quello della cassa): un clic, un file da aprire, nient'altro da installare.",
      action: hasAgent ? undefined : isWindowsBrowser() ? (
        <Button size="sm" loading={quickInstall.isPending} onClick={() => quickInstall.mutate()}>
          <Download className="size-4" /> Installa su questo computer
        </Button>
      ) : (
        <Button size="sm" onClick={() => setNewAgent(true)}>
          <Laptop className="size-4" /> Collega un computer
        </Button>
      ),
    },
    {
      done: hasPrinter,
      title: "Aggiungi la stampante",
      text: "Il computer cerca le stampanti in rete: scegli la tua e cosa deve stampare.",
      action: hasPrinter ? undefined : (
        <Button
          size="sm"
          variant={hasAgent ? "primary" : "secondary"}
          onClick={() => setPrinterDialog({ printer: null })}
        >
          <Plus className="size-4" /> Aggiungi stampante
        </Button>
      ),
    },
    {
      done: printedOnce,
      title: "Stampa di prova",
      text: "Se esce la pagina di prova, da ora ogni ordine accettato si stampa da solo.",
    },
  ];

  return (
    <AdminPage
      title="Stampanti"
      description="Le comande escono da sole quando accetti un ordine, su una o più stampanti."
      actions={
        <>
          <Button variant="secondary" onClick={() => setNewAgent(true)}>
            <Laptop className="size-4" /> Collega un computer
          </Button>
          <Button onClick={() => setPrinterDialog({ printer: null })}>
            <Plus className="size-4" /> Aggiungi stampante
          </Button>
        </>
      }
    >
      <div className="space-y-6">
        {!steps.every((s) => s.done) ? (
          <Panel title="Come iniziare" description="Tre passaggi, una volta sola.">
            <ol className="grid gap-3 md:grid-cols-3">
              {steps.map((s, i) => (
                <li
                  key={s.title}
                  className={cn(
                    "flex flex-col gap-2 rounded-xl p-4 ring-1",
                    s.done ? "bg-success-soft/50 ring-success/20" : "bg-surface-2 ring-line",
                  )}
                >
                  <p className="flex items-center gap-2 font-bold">
                    {s.done ? (
                      <CircleCheck className="size-5 text-success" />
                    ) : (
                      <span className="grid size-5 place-items-center rounded-full bg-ink-900 text-micro text-white">
                        {i + 1}
                      </span>
                    )}
                    {s.title}
                  </p>
                  <p className="text-body-sm text-fg-muted">{s.text}</p>
                  {s.action ? <div className="mt-auto pt-1">{s.action}</div> : null}
                </li>
              ))}
            </ol>
          </Panel>
        ) : null}

        <Panel
          title="Stampanti"
          description={
            data.live
              ? "In servizio: le comande escono subito."
              : `Nessuno sta usando il gestionale: i computer di stampa controllano ogni ${everyMinutes(data.standbyMinutes)}. Appena qualcuno lo apre, la stampa torna immediata.`
          }
        >
          {data.printers.length === 0 ? (
            <p className="text-body-sm text-fg-muted">
              Nessuna stampante. Aggiungi la prima con «Aggiungi stampante».
            </p>
          ) : (
            <ul className="grid gap-4 lg:grid-cols-2">
              {data.printers.map((p) => {
                const status = STATUS[p.status];
                const agent = data.agents.find((a) => a.id === p.agentId);
                const connection =
                  p.transport === "tcp"
                    ? `${p.host}:${p.port}`
                    : p.transport === "fpmate"
                      ? `${p.host} · fiscale`
                      : p.transport === "windows-share"
                        ? `Windows: ${p.target}`
                        : p.target;
                return (
                  <li
                    key={p.id}
                    className={cn(
                      "rounded-2xl bg-surface-2/60 p-4 ring-1 ring-line",
                      !p.isEnabled && "opacity-60",
                    )}
                  >
                    <div className="flex items-start gap-3">
                      <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-ink-900 text-white">
                        <Printer className="size-5" />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="flex flex-wrap items-center gap-2 font-bold">
                          {p.name}
                          <Badge tone="outline">{ROLE_LABEL[p.role]}</Badge>
                          {!p.isEnabled ? <Badge>Disattivata</Badge> : null}
                        </p>
                        <p className="truncate text-body-sm text-fg-muted">
                          {p.modelName} · {connection}
                        </p>
                        <p className="text-caption text-fg-subtle">
                          {agent
                            ? `Tramite ${agent.name}`
                            : "Nessun computer di stampa: scegline uno in Modifica"}
                        </p>
                      </div>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1.5 rounded-full bg-surface px-2.5 py-1 text-caption font-semibold ring-1 ring-line">
                        <span className={cn("size-2 rounded-full", DOT[status.tone])} />
                        {status.label}
                        {p.statusAt ? (
                          <span className="font-normal text-fg-subtle">· {ago(p.statusAt, now)}</span>
                        ) : null}
                      </span>
                      <Badge tone={p.autoPrint ? "success" : "neutral"}>
                        {p.autoPrint ? "Automatica" : "Solo a mano"}
                      </Badge>
                      {p.showPrices ? <Badge tone="info">Con prezzi</Badge> : null}
                      {p.copies > 1 ? <Badge>{p.copies} copie</Badge> : null}
                      <Badge tone="outline">
                        {p.categoryIds.length ? p.categoryIds.map(categoryName).join(", ") : "Tutto il menu"}
                      </Badge>
                      {p.sideCategoryIds.length ? (
                        <Badge tone="outline">
                          {p.sideCategoryIds.map(categoryName).join(", ")} solo con{" "}
                          {p.sideWithCategoryIds.map(categoryName).join(", ")}
                        </Badge>
                      ) : null}
                      {p.fulfillmentTypes.length === 1 ? (
                        <Badge tone="outline">
                          Solo {p.fulfillmentTypes[0] === "DELIVERY" ? "consegne" : "ritiri"}
                        </Badge>
                      ) : null}
                    </div>
                    {p.statusDetail && p.status !== "ONLINE" ? (
                      <p
                        className={cn(
                          "mt-2 text-body-sm",
                          status.tone === "danger" ? "text-danger" : "text-fg-muted",
                        )}
                      >
                        {p.statusDetail}
                      </p>
                    ) : null}
                    {p.pendingJobs || p.failedJobs ? (
                      <p className="mt-2 text-body-sm font-semibold text-warning">
                        {[
                          p.pendingJobs ? `${p.pendingJobs} in attesa di stampa` : null,
                          p.failedJobs ? `${p.failedJobs} non stampate nelle ultime 24 ore` : null,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                    ) : null}
                    <div className="mt-4 flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        loading={test.isPending && test.variables?.id === p.id}
                        onClick={() => test.mutate(p)}
                      >
                        <Printer className="size-4" /> Stampa di prova
                      </Button>
                      <Button size="sm" variant="secondary" onClick={() => setPreview(p)}>
                        <Eye className="size-4" /> Anteprima
                      </Button>
                      <Button size="sm" variant="secondary" onClick={() => setPrinterDialog({ printer: p })}>
                        <Pencil className="size-4" /> Modifica
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="text-danger"
                        onClick={() => setConfirm({ kind: "printer", printer: p })}
                      >
                        <Trash2 className="size-4" /> Elimina
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>

        <Panel
          title="Computer di stampa"
          description="I computer del locale con Le Palme Stampa installato: ricevono le comande e le mandano alle stampanti."
          actions={
            <Button size="sm" variant="secondary" onClick={() => setNewAgent(true)}>
              <Plus className="size-4" /> Collega
            </Button>
          }
        >
          {data.agents.length === 0 ? (
            <p className="text-body-sm text-fg-muted">Nessun computer collegato.</p>
          ) : (
            <ul className="divide-y divide-line">
              {data.agents.map((a) => (
                <li
                  key={a.id}
                  className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0"
                >
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-surface-3">
                    <Laptop className="size-5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="font-bold">{a.name}</p>
                    <p className="text-caption text-fg-muted">
                      {[
                        a.hostname,
                        a.version ? `versione ${a.version}` : null,
                        `chiave …${a.tokenHint}`,
                        a.lastSeenAt ? `ultimo contatto ${ago(a.lastSeenAt, now)}` : "mai collegato",
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </p>
                  </div>
                  <AgentState agent={a} standbyMinutes={data.standbyMinutes} />
                  {a.needsReinstall ? (
                    <div className="flex w-full items-start gap-2 rounded-xl bg-warning-soft px-3 py-2 text-body-sm">
                      <TriangleAlert className="mt-0.5 size-4 shrink-0" />
                      <p>
                        <span className="font-semibold">Versione da aggiornare a mano.</span> Questa versione
                        non si aggiorna da sola: dal computer del locale premi «Rinnova chiave» e rifai
                        l&apos;installazione. Le stampanti restano collegate e da lì in poi si aggiorna da
                        sola.
                      </p>
                    </div>
                  ) : null}
                  {a.discovered.some((d) => !d.printerName) ? (
                    <div className="flex w-full flex-wrap items-center gap-2 rounded-xl bg-info-soft/60 px-3 py-2 text-body-sm">
                      <span className="font-semibold">Trovate in rete:</span>
                      {a.discovered
                        .filter((d) => !d.printerName)
                        .map((d) => (
                          <Button
                            key={`${d.host}:${d.port}`}
                            size="sm"
                            variant="secondary"
                            onClick={() =>
                              setPrinterDialog({
                                printer: null,
                                prefill: { agentId: a.id, host: d.host, port: d.port, kind: d.kind },
                              })
                            }
                          >
                            <Plus className="size-4" /> {d.host}
                          </Button>
                        ))}
                    </div>
                  ) : null}
                  <div className="flex flex-wrap gap-1.5">
                    {a.state === "online" || a.state === "standby" ? (
                      <Button
                        size="sm"
                        variant="secondary"
                        loading={(scan.isPending && scan.variables === a.id) || a.scanning}
                        onClick={() => scan.mutate(a.id)}
                      >
                        <Search className="size-4" /> Cerca stampanti
                      </Button>
                    ) : null}
                    <Button size="sm" variant="ghost" onClick={() => setRenaming({ agent: a, name: a.name })}>
                      <Pencil className="size-4" />
                      <span className="sr-only">Rinomina</span>
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => setConfirm({ kind: "key", agent: a })}
                    >
                      <KeyRound className="size-4" /> {a.state === "never" ? "Istruzioni" : "Rinnova chiave"}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-danger"
                      onClick={() => setConfirm({ kind: "agent", agent: a })}
                    >
                      <X className="size-4" /> Scollega
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel
          title="Ultime stampe"
          description="Ogni comanda, ristampa e prova, con l'esito."
          padded={false}
        >
          {data.jobs.length === 0 ? (
            <p className="px-5 pb-5 text-body-sm text-fg-muted">Ancora nessuna stampa.</p>
          ) : (
            <ul className="divide-y divide-line">
              {data.jobs.map((j) => {
                const s = JOB_STATUS[j.status];
                return (
                  <li
                    key={j.id}
                    className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center sm:gap-4"
                  >
                    <span className="hidden w-28 shrink-0 text-caption text-fg-muted tabular-nums sm:block">
                      {formatOrderDate(j.createdAt, timeZone)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-body-sm font-semibold">
                        {JOB_KIND[j.kind]}
                        {j.orderNumber && j.orderId ? (
                          <>
                            {" "}
                            <Link
                              href={`/admin/ordini/${j.orderId}`}
                              className="text-brand-ink hover:underline"
                            >
                              #{j.orderNumber}
                            </Link>
                          </>
                        ) : null}{" "}
                        <span className="font-normal text-fg-muted">su {j.printerName}</span>
                      </p>
                      <p className="text-caption text-fg-subtle tabular-nums sm:hidden">
                        {formatOrderDate(j.createdAt, timeZone)}
                      </p>
                      {j.lastError && j.status !== "PRINTED" ? (
                        <p className="text-caption text-danger">{j.lastError}</p>
                      ) : j.warning ? (
                        <p className="text-caption text-warning">{j.warning}</p>
                      ) : j.status === "PRINTED" && j.confirmed ? (
                        <p className="text-caption text-fg-subtle">Confermata dalla stampante</p>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={s.tone} size="md">
                        {s.label}
                        {j.attempts > 1 && j.status !== "PRINTED" ? ` · ${j.attempts} tentativi` : ""}
                      </Badge>
                      {j.status === "FAILED" ? (
                        <Button
                          size="sm"
                          variant="secondary"
                          loading={jobAction.isPending && jobAction.variables?.id === j.id}
                          onClick={() => jobAction.mutate({ id: j.id, action: "retry" })}
                        >
                          <RotateCw className="size-4" /> Riprova
                        </Button>
                      ) : null}
                      {j.status === "PENDING" || j.status === "FAILED" ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => jobAction.mutate({ id: j.id, action: "cancel" })}
                        >
                          {j.status === "FAILED" ? "Ignora" : "Annulla"}
                        </Button>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      </div>

      {printerDialog ? (
        <PrinterDialog
          key={printerDialog.printer?.id ?? "new"}
          open
          onOpenChange={(o) => !o && setPrinterDialog(null)}
          printer={printerDialog.printer}
          prefill={printerDialog.prefill}
          overview={data}
        />
      ) : null}
      <NewAgentDialog open={newAgent} onOpenChange={setNewAgent} onCreated={startInstall} />
      <InstallDialog
        created={installing}
        agent={data.agents.find((a) => a.id === installing?.agent.id) ?? null}
        scriptPath={data.agentScriptPath}
        onClose={() => setInstalling(null)}
        onAddPrinter={(agentId, host, port, kind) => {
          setInstalling(null);
          setPrinterDialog({ printer: null, prefill: { agentId, host, port, kind } });
        }}
      />
      <PreviewDialog printer={preview} onClose={() => setPreview(null)} />
      <ConfirmDialog
        open={!!confirm}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={
          confirm?.kind === "printer"
            ? `Eliminare ${confirm.printer.name}?`
            : confirm?.kind === "agent"
              ? `Scollegare ${confirm.agent.name}?`
              : confirm?.kind === "key"
                ? `Nuova chiave per ${confirm.agent.name}?`
                : ""
        }
        description={
          confirm?.kind === "printer"
            ? "Non riceverà più comande. Lo storico delle sue stampe viene cancellato."
            : confirm?.kind === "agent"
              ? data.agents.length === 2
                ? `La sua chiave smette di funzionare e le sue stampanti passano da sole a ${data.agents.find((a) => a.id !== confirm.agent.id)?.name ?? "l’altro computer"}.`
                : "La sua chiave smette di funzionare. Se resta un solo computer, le stampanti passano da sole a quello; altrimenti scegli tu in Modifica."
              : "La chiave attuale smette subito di funzionare: dovrai reinstallare Le Palme Stampa con quella nuova."
        }
        confirmLabel={
          confirm?.kind === "printer"
            ? "Elimina"
            : confirm?.kind === "agent"
              ? "Scollega"
              : "Crea nuova chiave"
        }
        tone={confirm?.kind === "key" ? "primary" : "danger"}
        busy={remove.isPending}
        onConfirm={() => remove.mutate()}
      />
      <Dialog
        open={!!renaming}
        onOpenChange={(o) => !o && setRenaming(null)}
        title="Rinomina computer"
        size="sm"
        footer={
          <div className="flex justify-end gap-2.5">
            <Button variant="ghost" onClick={() => setRenaming(null)}>
              Annulla
            </Button>
            <Button loading={rename.isPending} onClick={() => rename.mutate()}>
              Salva
            </Button>
          </div>
        }
      >
        <div className="px-5 pb-5 sm:px-6">
          <Field label="Nome">
            {(p) => (
              <Input
                {...p}
                value={renaming?.name ?? ""}
                maxLength={60}
                onChange={(e) => setRenaming((r) => (r ? { ...r, name: e.target.value } : r))}
              />
            )}
          </Field>
        </div>
      </Dialog>
    </AdminPage>
  );
}
