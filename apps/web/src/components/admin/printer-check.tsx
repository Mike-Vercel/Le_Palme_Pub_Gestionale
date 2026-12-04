"use client";

import type { PrinterCheckDTO } from "@lepalme/types";
import { CircleAlert, CircleCheck, Printer } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { api } from "@/lib/api";
import { cn } from "@/lib/cn";

/** Once per app launch (a new window of the installed app = a new session). */
const SESSION_KEY = "lepalme:printer-check";
const POLL_MS = 1_000;
/** The print computer answers within seconds; after this the states known so far are shown. */
const GIVE_UP_MS = 15_000;
/** All ready: the window closes by itself after this. */
const CLOSE_OK_MS = 1_400;

type Phase = "checking" | "ok" | "problems";

/**
 * "Controllo stampanti…" when the back office opens: the print computer checks every enabled
 * printer right away (and finds again one whose address changed), so the kitchen knows before the
 * first order whether the tickets will come out. Shown only while the restaurant is open.
 */
export function PrinterCheck({ enabled, canManage }: { enabled: boolean; canManage: boolean }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [phase, setPhase] = useState<Phase>("checking");
  const [result, setResult] = useState<PrinterCheckDTO | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (!enabled || started.current) return;
    started.current = true;
    try {
      if (sessionStorage.getItem(SESSION_KEY)) return;
      sessionStorage.setItem(SESSION_KEY, "1");
    } catch {
      /* storage disabled: check anyway */
    }
    const controller = new AbortController();
    let closeTimer: ReturnType<typeof setTimeout> | undefined;
    void (async () => {
      let request: { requestedAt: string; printers: number; live: boolean };
      try {
        request = await api.admin.printing.check();
      } catch {
        return; // no permission or offline: the kitchen still shows its own print alerts
      }
      if (request.printers === 0 || !request.live || controller.signal.aborted) return;
      setOpen(true);
      const giveUpAt = Date.now() + GIVE_UP_MS;
      let last: PrinterCheckDTO | null = null;
      while (!controller.signal.aborted) {
        try {
          last = await api.admin.printing.checkResult(request.requestedAt, controller.signal);
          setResult(last);
        } catch {
          if (controller.signal.aborted) return;
        }
        if (last?.done || Date.now() >= giveUpAt) break;
        await new Promise((r) => setTimeout(r, POLL_MS));
      }
      if (controller.signal.aborted) return;
      const ok = !!last && last.problems.length === 0 && last.printers.every((p) => p.ok);
      setPhase(ok ? "ok" : "problems");
      if (ok) closeTimer = setTimeout(() => setOpen(false), CLOSE_OK_MS);
    })();
    return () => {
      controller.abort();
      clearTimeout(closeTimer);
    };
  }, [enabled]);

  if (!open) return null;
  const checking = phase === "checking";
  const title = checking
    ? "Controllo stampanti…"
    : phase === "ok"
      ? "Stampanti pronte"
      : "Controlla le stampanti";
  const printerProblems = new Set(result?.printers.filter((p) => !p.ok).map((p) => p.name) ?? []);
  // Problems of the computers (not of a single printer) are listed under the printers.
  const general = (result?.problems ?? []).filter(
    (m) => ![...printerProblems].some((n) => m.startsWith(`${n}:`)),
  );

  return (
    <Dialog
      open
      onOpenChange={(v) => !v && setOpen(false)}
      size="sm"
      title={title}
      description={
        checking
          ? "Il computer del locale sta controllando che le comande possano uscire."
          : phase === "ok"
            ? "Le comande usciranno regolarmente."
            : "Alcune comande potrebbero non uscire finché non si sistema."
      }
      footer={
        checking ? null : (
          <div className="flex flex-wrap justify-end gap-2">
            {phase === "problems" && canManage ? (
              <Button
                variant="secondary"
                onClick={() => {
                  setOpen(false);
                  router.push("/admin/stampanti");
                }}
              >
                Apri Stampanti
              </Button>
            ) : null}
            <Button variant={phase === "ok" ? "dark" : "primary"} onClick={() => setOpen(false)}>
              Continua
            </Button>
          </div>
        )
      }
    >
      <div className="space-y-4 px-5 pb-5 sm:px-6" aria-live="polite">
        <ul className="divide-y divide-line overflow-hidden rounded-2xl bg-surface ring-1 ring-line">
          {(result?.printers ?? []).map((p) => {
            const waiting = checking && !p.ok;
            return (
              <li key={p.id} className="flex items-center gap-3 px-4 py-3">
                <span
                  className={cn(
                    "grid size-9 shrink-0 place-items-center rounded-full",
                    waiting
                      ? "bg-surface-2 text-fg-muted"
                      : p.ok
                        ? "bg-success-soft text-success"
                        : "bg-danger-soft text-danger",
                  )}
                >
                  {waiting ? (
                    <Spinner className="size-4.5" label={`Controllo ${p.name}`} />
                  ) : p.ok ? (
                    <CircleCheck className="size-5" aria-hidden />
                  ) : (
                    <CircleAlert className="size-5" aria-hidden />
                  )}
                </span>
                <div className="min-w-0">
                  <p className="font-semibold">{p.name}</p>
                  <p className="text-body-sm text-fg-muted">{waiting ? "Controllo in corso…" : p.message}</p>
                </div>
              </li>
            );
          })}
          {!result ? (
            <li className="flex items-center gap-3 px-4 py-3 text-fg-muted">
              <span className="grid size-9 place-items-center rounded-full bg-surface-2">
                <Printer className="size-5" aria-hidden />
              </span>
              <Spinner className="size-4.5" label="Controllo in corso" />
            </li>
          ) : null}
        </ul>
        {!checking && general.length > 0 ? (
          <ul className="space-y-2 rounded-2xl bg-danger-soft px-4 py-3 text-body-sm text-danger">
            {general.map((m) => (
              <li key={m}>{m}</li>
            ))}
          </ul>
        ) : null}
      </div>
    </Dialog>
  );
}
