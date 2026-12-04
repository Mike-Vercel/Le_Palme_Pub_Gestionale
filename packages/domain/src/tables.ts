/**
 * Dining rooms and tables (table service).
 */

/** Label for a table added to a room: the number after the highest numbered one ("1"…"10" → "11"). */
export function nextTableLabel(labels: readonly string[]): string {
  const numbers = labels.map((l) => l.trim()).filter((l) => /^\d+$/.test(l));
  return String(Math.max(0, ...numbers.map(Number)) + 1);
}

/** How a table reads on screen and on the comanda: "Le Palme · Tavolo 5". */
export function tableDisplayName(roomName: string, label: string): string {
  return `${roomName} · Tavolo ${label}`;
}
