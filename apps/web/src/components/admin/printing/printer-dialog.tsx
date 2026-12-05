"use client";

import type { PrinterDTO, PrinterRole, PrintingOverviewDTO } from "@lepalme/types";
import type { printerInput } from "@lepalme/validation";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { useState } from "react";
import type { z } from "zod";
import { Chip } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/choice";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { toast } from "@/components/ui/toaster";
import { ApiError, api } from "@/lib/api";
import { firstErrors } from "@/lib/admin/forms";
import { cn } from "@/lib/cn";

type Input = z.input<typeof printerInput>;
type Transport = PrinterDTO["transport"];

export const ROLE_LABEL: Record<PrinterRole, string> = {
  KITCHEN: "Cucina",
  CASHIER: "Cassa",
  BAR: "Bar",
  OTHER: "Altro",
};

const TRANSPORT_LABEL: Record<Transport, string> = {
  tcp: "In rete (indirizzo IP)",
  "windows-share": "Condivisa su Windows (USB)",
  device: "USB su Linux / Raspberry Pi",
  fpmate: "In rete (stampante fiscale Epson)",
};

const FISCAL_MODEL = "epson-fp-rt";

const selectClass =
  "h-12 w-full rounded-md bg-surface px-3.5 text-body text-fg ring-1 ring-line ring-inset focus:outline-none focus:ring-2 focus:ring-ink-900 dark:focus:ring-white";

type Prefill = { agentId: string; host: string; port: number; kind?: "escpos" | "fpmate" };

function initialForm(printer: PrinterDTO | null, overview: PrintingOverviewDTO, prefill?: Prefill): Input {
  if (printer)
    return {
      name: printer.name,
      role: printer.role,
      model: printer.model,
      agentId: printer.agentId,
      transport: printer.transport,
      host: printer.host,
      port: printer.port,
      target: printer.target,
      paperWidthMm: printer.paperWidthMm === 58 ? 58 : 80,
      columns: printer.columns,
      codePage: (printer.codePage as Input["codePage"]) ?? null,
      copies: printer.copies,
      showPrices: printer.showPrices,
      autoPrint: printer.autoPrint,
      printCancellations: printer.printCancellations,
      categoryIds: printer.categoryIds,
      fulfillmentTypes: printer.fulfillmentTypes,
      statusCheck: printer.statusCheck,
      isEnabled: printer.isEnabled,
    };
  const first = overview.printers.length === 0;
  const fiscal = prefill?.kind === "fpmate";
  return {
    // The first printer usually does everything: kitchen ticket with the order total.
    name: first ? "Cucina" : "",
    role: "KITCHEN",
    model: fiscal ? FISCAL_MODEL : (overview.models[0]?.id ?? "epson-tm-t20iii"),
    agentId: prefill?.agentId ?? overview.agents[0]?.id ?? null,
    transport: fiscal ? "fpmate" : "tcp",
    host: prefill?.host ?? "",
    port: prefill?.port ?? (fiscal ? 80 : 9100),
    target: null,
    paperWidthMm: 80,
    columns: null,
    codePage: null,
    copies: 1,
    showPrices: false,
    autoPrint: true,
    printCancellations: false,
    categoryIds: [],
    fulfillmentTypes: [],
    statusCheck: true,
    isEnabled: true,
  };
}

function Toggle({
  label,
  hint,
  checked,
  onChange,
}: {
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-4 rounded-xl bg-surface p-3.5 ring-1 ring-line">
      <span className="min-w-0">
        <span className="block text-body-sm font-semibold">{label}</span>
        {hint ? <span className="mt-0.5 block text-caption text-fg-muted">{hint}</span> : null}
      </span>
      <Switch checked={checked} onCheckedChange={onChange} aria-label={label} />
    </label>
  );
}

export function PrinterDialog({
  open,
  onOpenChange,
  printer,
  prefill,
  overview,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  printer: PrinterDTO | null;
  /** From "Trovate in rete": computer and address already chosen. */
  prefill?: Prefill;
  overview: PrintingOverviewDTO;
}) {
  const qc = useQueryClient();
  const [form, setForm] = useState<Input>(() => initialForm(printer, overview, prefill));
  const categoryName = (id: string) => overview.categories.find((c) => c.id === id)?.name ?? "Sezione eliminata";
  // Printers found on the network by the chosen computer (not yet used by another printer).
  const found = (overview.agents.find((a) => a.id === form.agentId)?.discovered ?? []).filter(
    (d) => !d.printerName || (printer && d.host === printer.host && d.port === printer.port),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [advanced, setAdvanced] = useState(false);
  const set = <K extends keyof Input>(key: K, value: Input[K]) => setForm((f) => ({ ...f, [key]: value }));
  const model = overview.models.find((m) => m.id === form.model) ?? overview.models[0]!;
  const transport = (form.transport ?? "tcp") as Transport;
  const autoColumns = form.paperWidthMm === 58 ? model.columns[58] : model.columns[80];

  const save = useMutation({
    mutationFn: () =>
      printer ? api.admin.printing.updatePrinter(printer.id, form) : api.admin.printing.createPrinter(form),
    onSuccess: async (saved) => {
      await qc.invalidateQueries({ queryKey: ["admin", "printing"] });
      toast.success(printer ? "Stampante aggiornata" : `${saved.name} aggiunta`, {
        description: printer ? undefined : "Ora premi «Stampa di prova» per verificare il collegamento.",
      });
      onOpenChange(false);
    },
    onError: (e) => {
      if (e instanceof ApiError) {
        setErrors(firstErrors(e.fieldErrors));
        toast.error(e.message);
      } else toast.error("Salvataggio non riuscito.");
    },
  });

  const setRole = (role: PrinterRole) =>
    setForm((f) => ({
      ...f,
      role,
      // The till copy carries prices; kitchen and bar tickets do not.
      showPrices: role === "CASHIER",
      name: !f.name || Object.values(ROLE_LABEL).includes(f.name) ? ROLE_LABEL[role] : f.name,
    }));

  const toggleCategory = (id: string) =>
    set(
      "categoryIds",
      (form.categoryIds ?? []).includes(id)
        ? (form.categoryIds ?? []).filter((c) => c !== id)
        : [...(form.categoryIds ?? []), id],
    );
  const toggleFulfillment = (type: "DELIVERY" | "PICKUP" | "DINE_IN") => {
    const current = form.fulfillmentTypes ?? [];
    set("fulfillmentTypes", current.includes(type) ? current.filter((t) => t !== type) : [...current, type]);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={printer ? `Modifica ${printer.name}` : "Aggiungi una stampante"}
      description="Le comande escono da sole su questa stampante quando accetti un ordine."
      size="lg"
      footer={
        <div className="flex justify-end gap-2.5">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Annulla
          </Button>
          <Button loading={save.isPending} onClick={() => save.mutate()}>
            {printer ? "Salva" : "Aggiungi stampante"}
          </Button>
        </div>
      }
    >
      <div className="space-y-6 px-5 pb-5 sm:px-6">
        <section className="space-y-4">
          <div>
            <p className="mb-2 text-body-sm font-semibold">Postazione</p>
            <Segmented
              ariaLabel="Postazione"
              value={form.role ?? "KITCHEN"}
              onChange={setRole}
              options={(Object.keys(ROLE_LABEL) as PrinterRole[]).map((r) => ({
                value: r,
                label: ROLE_LABEL[r],
              }))}
            />
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Nome" error={errors.name} hint="Si legge in cima alla comanda.">
              {(p) => (
                <Input
                  {...p}
                  value={form.name}
                  maxLength={40}
                  onChange={(e) => set("name", e.target.value)}
                />
              )}
            </Field>
            <Field label="Modello" hint={model.description}>
              {(p) => (
                <select
                  {...p}
                  className={selectClass}
                  value={form.model}
                  onChange={(e) => {
                    const next = overview.models.find((m) => m.id === e.target.value)!;
                    setForm((f) => ({
                      ...f,
                      model: next.id,
                      transport: next.transports.includes(transport) ? transport : next.transports[0]!,
                      port: next.defaults.port,
                    }));
                  }}
                >
                  {overview.models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.brand} {m.name}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          </div>
        </section>

        <section className="space-y-4">
          <p className="text-body-sm font-semibold">Collegamento</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label="Computer di stampa"
              error={errors.agentId}
              hint={
                overview.agents.length === 0
                  ? "Prima collega un computer del locale (pulsante «Collega un computer»)."
                  : "Il computer del locale che manda le comande a questa stampante."
              }
            >
              {(p) => (
                <select
                  {...p}
                  className={selectClass}
                  value={form.agentId ?? ""}
                  onChange={(e) => set("agentId", e.target.value || null)}
                >
                  <option value="">Nessuno</option>
                  {overview.agents.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}
                    </option>
                  ))}
                </select>
              )}
            </Field>
            <Field label="Tipo di collegamento">
              {(p) => (
                <select
                  {...p}
                  className={selectClass}
                  value={transport}
                  onChange={(e) => set("transport", e.target.value as Transport)}
                >
                  {model.transports.map((t) => (
                    <option key={t} value={t}>
                      {TRANSPORT_LABEL[t]}
                    </option>
                  ))}
                </select>
              )}
            </Field>
          </div>
          {transport === "tcp" || transport === "fpmate" ? (
            <div className="grid gap-4 sm:grid-cols-[1fr_140px]">
              <Field
                label="Indirizzo IP della stampante"
                error={errors.host}
                hint="Sul foglio di stato (pulsantino sul retro della stampante, accanto alla presa di rete, premuto 3 secondi) o nell'elenco dispositivi del router."
              >
                {(p) => (
                  <Input
                    {...p}
                    inputMode="decimal"
                    placeholder="192.168.1.50"
                    value={form.host ?? ""}
                    onChange={(e) => set("host", e.target.value.trim() || null)}
                  />
                )}
              </Field>
              <Field
                label="Porta"
                error={errors.port}
                hint={transport === "fpmate" ? "80 per le stampanti fiscali." : "Quasi sempre 9100."}
              >
                {(p) => (
                  <Input
                    {...p}
                    inputMode="numeric"
                    value={String(form.port ?? (transport === "fpmate" ? 80 : 9100))}
                    onChange={(e) =>
                      set(
                        "port",
                        Number(e.target.value.replace(/\D/g, "")) || (transport === "fpmate" ? 80 : 9100),
                      )
                    }
                  />
                )}
              </Field>
              {found.length ? (
                <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
                  <span className="text-caption font-semibold text-fg-muted">Trovate in rete:</span>
                  {found.map((d) => (
                    <Chip
                      key={`${d.host}:${d.port}`}
                      selected={form.host === d.host && form.port === d.port}
                      onClick={() =>
                        setForm((f) => ({
                          ...f,
                          host: d.host,
                          port: d.port,
                          // A fiscal printer (RT) is always driven with non-fiscal documents.
                          ...(d.kind === "fpmate"
                            ? { model: FISCAL_MODEL, transport: "fpmate" as const }
                            : {}),
                        }))
                      }
                    >
                      {d.host}
                      {d.kind === "fpmate" ? " · fiscale" : d.port !== 9100 ? `:${d.port}` : ""}
                    </Chip>
                  ))}
                </div>
              ) : null}
            </div>
          ) : (
            <Field
              label={
                transport === "windows-share" ? "Nome di condivisione in Windows" : "Porta del dispositivo"
              }
              error={errors.target}
              hint={
                transport === "windows-share"
                  ? "Stampante installata su questo computer e condivisa (Proprietà stampante → Condivisione), es. EPSON-CUCINA."
                  : "Di solito /dev/usb/lp0."
              }
            >
              {(p) => (
                <Input
                  {...p}
                  placeholder={transport === "windows-share" ? "EPSON-CUCINA" : "/dev/usb/lp0"}
                  value={form.target ?? ""}
                  onChange={(e) => set("target", e.target.value || null)}
                />
              )}
            </Field>
          )}
        </section>

        <section className="space-y-4">
          <p className="text-body-sm font-semibold">Cosa stampa</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <p className="mb-2 text-caption font-medium text-fg-muted">Carta</p>
              <Segmented
                ariaLabel="Larghezza carta"
                value={String(form.paperWidthMm ?? 80) as "80" | "58"}
                onChange={(v) => set("paperWidthMm", Number(v) as 58 | 80)}
                options={[
                  { value: "80", label: "80 mm" },
                  { value: "58", label: "58 mm" },
                ]}
              />
            </div>
            <div>
              <p className="mb-2 text-caption font-medium text-fg-muted">Copie per ordine</p>
              <Segmented
                ariaLabel="Copie"
                value={String(form.copies ?? 1) as "1" | "2" | "3"}
                onChange={(v) => set("copies", Number(v))}
                options={[
                  { value: "1", label: "1" },
                  { value: "2", label: "2" },
                  { value: "3", label: "3" },
                ]}
              />
            </div>
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2">
            <Toggle
              label="Stampa da sola quando accetti un ordine"
              hint="Spenta: stampi solo a mano, dall'ordine."
              checked={form.autoPrint ?? true}
              onChange={(v) => set("autoPrint", v)}
            />
            <Toggle
              label="Prezzi e totale"
              hint="Copia per la cassa o per il cliente (documento non fiscale)."
              checked={form.showPrices ?? false}
              onChange={(v) => set("showPrices", v)}
            />
            <Toggle
              label="Avvisa se un ordine viene annullato"
              hint="Stampa «ORDINE ANNULLATO» se la comanda era già uscita."
              checked={form.printCancellations ?? false}
              onChange={(v) => set("printCancellations", v)}
            />
            <Toggle
              label="Controlla carta e coperchio"
              hint="Avvisa in cucina se la carta finisce. Spegnila solo se la stampante non lo supporta."
              checked={form.statusCheck ?? true}
              onChange={(v) => set("statusCheck", v)}
            />
          </div>
          <div>
            <p className="mb-2 text-caption font-medium text-fg-muted">
              Categorie del menu{" "}
              <span className="font-normal">
                · {form.categoryIds?.length ? "solo quelle scelte" : "tutto il menu"}
              </span>
            </p>
            <div className="flex flex-wrap gap-2">
              {overview.categories.map((c) => (
                <Chip
                  key={c.id}
                  selected={form.categoryIds?.includes(c.id)}
                  onClick={() => toggleCategory(c.id)}
                >
                  {c.name}
                </Chip>
              ))}
            </div>
            {printer?.sideCategoryIds.length ? (
              <p className="mt-2 text-caption font-semibold">
                {printer.sideCategoryIds.map(categoryName).join(", ")}: qui solo se nella comanda c&apos;è anche{" "}
                {printer.sideWithCategoryIds.map(categoryName).join(", ")}.
              </p>
            ) : null}
            <p className="mt-2 text-caption text-fg-muted">
              Esempio: una stampante al bar con solo le bevande. La comanda dice quanti altri prodotti ci sono
              nelle altre postazioni.
            </p>
          </div>
          <div>
            <p className="mb-2 text-caption font-medium text-fg-muted">
              Ordini{" "}
              <span className="font-normal">
                · {form.fulfillmentTypes?.length ? "solo quelli scelti" : "tutti"}
              </span>
            </p>
            <div className="flex gap-2">
              <Chip
                selected={form.fulfillmentTypes?.includes("DINE_IN")}
                onClick={() => toggleFulfillment("DINE_IN")}
              >
                Al tavolo
              </Chip>
              <Chip
                selected={form.fulfillmentTypes?.includes("PICKUP")}
                onClick={() => toggleFulfillment("PICKUP")}
              >
                Asporto
              </Chip>
            </div>
          </div>
        </section>

        <section>
          <button
            type="button"
            onClick={() => setAdvanced((v) => !v)}
            className="flex items-center gap-1.5 text-body-sm font-semibold text-fg-muted hover:text-fg"
            aria-expanded={advanced}
          >
            Avanzate <ChevronDown className={cn("size-4 transition-transform", advanced && "rotate-180")} />
          </button>
          {advanced ? (
            <div className="mt-4 space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <Field
                  label="Caratteri per riga"
                  error={errors.columns}
                  hint={`Vuoto = automatico (${autoColumns}). Cambialo solo se le righe vanno a capo male.`}
                >
                  {(p) => (
                    <Input
                      {...p}
                      inputMode="numeric"
                      placeholder={String(autoColumns)}
                      value={form.columns ? String(form.columns) : ""}
                      onChange={(e) => set("columns", Number(e.target.value.replace(/\D/g, "")) || null)}
                    />
                  )}
                </Field>
                <Field
                  label="Tabella caratteri"
                  hint="Se le lettere accentate escono sbagliate, prova un'altra tabella."
                >
                  {(p) => (
                    <select
                      {...p}
                      className={selectClass}
                      value={form.codePage ?? ""}
                      onChange={(e) => set("codePage", (e.target.value || null) as Input["codePage"])}
                    >
                      <option value="">Automatica ({model.defaults.codePage.toUpperCase()})</option>
                      {overview.codePages.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.label}
                        </option>
                      ))}
                    </select>
                  )}
                </Field>
              </div>
              <Toggle
                label="Stampante attiva"
                hint="Spenta: non riceve nessuna comanda (es. stampante in riparazione)."
                checked={form.isEnabled ?? true}
                onChange={(v) => set("isEnabled", v)}
              />
            </div>
          ) : null}
        </section>
      </div>
    </Dialog>
  );
}
