/**
 * Printer models Le Palme Pub can drive. Each model states what it really supports: not every printer
 * speaks the same protocol, reports its status or confirms that a page came out.
 *
 * Adding a printer = adding a model here (and, for a new protocol, a driver next to escpos.ts or
 * a transport in the local print service).
 */

/** How the local print service reaches the printer. */
export type PrintTransport =
  /** Network (Ethernet/Wi-Fi): raw data on a TCP port, 9100 for nearly every thermal printer. */
  | "tcp"
  /** Printer installed on the Windows PC and shared: data goes through the Windows print queue. */
  | "windows-share"
  /** Device file on Linux / Raspberry Pi (e.g. /dev/usb/lp0 for a USB printer). */
  | "device"
  /** Epson fiscal printer (RT) on the network: HTTP to fpmate.cgi, non-fiscal documents. */
  | "fpmate";

/** How the printer reports paper/cover/offline state, if it does. */
export type StatusProtocol = "escpos-dle-eot" | "fpmate" | "none";

/** How the printer confirms that the data has actually been printed, if it does. */
export type PrintConfirmation = "escpos-process-id" | "fpmate" | "none";

/** Character table used for accented letters and the euro sign. */
export type CodePage = "cp858" | "cp850" | "wpc1252" | "ascii";

/** Data format produced by the server for the printer. */
export type RenderFormat = "escpos" | "fpmate";

export interface PrinterCapabilities {
  /** Automatic paper cutter. */
  cutter: boolean;
  /** White-on-black text (order number). */
  invert: boolean;
  /** Double width/height text. */
  bigText: boolean;
  status: StatusProtocol;
  confirm: PrintConfirmation;
}

export interface PrinterModel {
  id: string;
  brand: string;
  name: string;
  description: string;
  format: RenderFormat;
  transports: readonly PrintTransport[];
  defaults: { port: number; paperWidthMm: 58 | 80; codePage: CodePage };
  /** Characters per line in the normal font, by paper width. */
  columns: Readonly<Record<58 | 80, number>>;
  capabilities: PrinterCapabilities;
}

export const PRINTER_MODELS: readonly PrinterModel[] = [
  {
    id: "epson-tm-t20iii",
    brand: "Epson",
    name: "TM-T20III",
    description: "Stampante termica per comande (M267E), carta 80 o 58 mm, rete Ethernet/Wi-Fi o USB.",
    format: "escpos",
    transports: ["tcp", "windows-share", "device"],
    defaults: { port: 9100, paperWidthMm: 80, codePage: "cp858" },
    // 576 dots (80 mm) / 420 dots (58 mm), font A 12×24.
    columns: { 80: 48, 58: 35 },
    capabilities: {
      cutter: true,
      invert: true,
      bigText: true,
      status: "escpos-dle-eot",
      confirm: "escpos-process-id",
    },
  },
  {
    id: "epson-tm",
    brand: "Epson",
    name: "Altra Epson serie TM",
    description: "TM-T20II, TM-T88V/VI/VII, TM-m30, TM-m30II/III e simili, in modalità ESC/POS.",
    format: "escpos",
    transports: ["tcp", "windows-share", "device"],
    defaults: { port: 9100, paperWidthMm: 80, codePage: "cp858" },
    columns: { 80: 48, 58: 35 },
    capabilities: {
      cutter: true,
      invert: true,
      bigText: true,
      status: "escpos-dle-eot",
      confirm: "escpos-process-id",
    },
  },
  {
    id: "epson-fp-rt",
    brand: "Epson",
    name: "Stampante fiscale RT (FP-81 II, FP-90 III)",
    description:
      "Registratore telematico Epson usato anche per le comande (es. con CWA). Le Palme Pub stampa documenti non fiscali: scontrini e memoria fiscale non vengono toccati.",
    format: "fpmate",
    transports: ["fpmate"],
    defaults: { port: 80, paperWidthMm: 80, codePage: "wpc1252" },
    columns: { 80: 42, 58: 32 },
    capabilities: {
      cutter: true,
      invert: false,
      bigText: true,
      status: "fpmate",
      confirm: "fpmate",
    },
  },
  {
    id: "generic-escpos",
    brand: "Generica",
    name: "Stampante ESC/POS",
    description:
      "Xprinter, Bixolon, Citizen, Sunmi, Star in emulazione ESC/POS e altre compatibili. Lo stato carta potrebbe non essere disponibile.",
    format: "escpos",
    transports: ["tcp", "windows-share", "device"],
    defaults: { port: 9100, paperWidthMm: 80, codePage: "cp858" },
    // Most clones: 576 dots (80 mm) / 384 dots (58 mm).
    columns: { 80: 48, 58: 32 },
    capabilities: {
      cutter: true,
      invert: true,
      bigText: true,
      // Asked, but a missing answer is treated as "unknown", never as an error.
      status: "escpos-dle-eot",
      confirm: "none",
    },
  },
];

export const DEFAULT_PRINTER_MODEL = "epson-tm-t20iii";

export function printerModel(id: string): PrinterModel {
  return PRINTER_MODELS.find((m) => m.id === id) ?? PRINTER_MODELS[0]!;
}

export const CODE_PAGES: readonly { id: CodePage; label: string }[] = [
  { id: "cp858", label: "PC858 (multilingue con €), consigliata per Epson" },
  { id: "cp850", label: "PC850 (multilingue, senza €)" },
  { id: "wpc1252", label: "Windows-1252" },
  { id: "ascii", label: "Solo lettere senza accenti" },
];

export const TRANSPORT_LABELS: Record<PrintTransport, string> = {
  tcp: "Rete (indirizzo IP)",
  "windows-share": "Stampante condivisa su Windows",
  device: "Porta USB su Linux / Raspberry Pi",
  fpmate: "In rete (stampante fiscale Epson)",
};

/** Characters per line for a printer, honouring a manual override. */
export function columnsFor(model: PrinterModel, paperWidthMm: number, override?: number | null): number {
  if (override && override >= 24 && override <= 64) return override;
  return paperWidthMm <= 58 ? model.columns[58] : model.columns[80];
}
