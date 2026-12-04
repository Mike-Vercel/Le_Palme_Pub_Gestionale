/**
 * End of the business day. The pub works past midnight: a day that nobody closed by hand is closed
 * automatically at 06:00 (restaurant time), the start of the next one.
 */
export const AUTO_CLOSE_HOUR = 6;

function localParts(at: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return { year: get("year"), month: get("month"), day: get("day"), hour: get("hour"), minute: get("minute"), second: get("second") };
}

/** The instant of a wall-clock time in a time zone (daylight saving included). */
export function zonedTime(year: number, month: number, day: number, hour: number, timeZone: string): Date {
  const guess = Date.UTC(year, month - 1, day, hour);
  const p = localParts(new Date(guess), timeZone);
  const offset = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - guess;
  const at = guess - offset;
  // On the day the clocks change the offset at the result can differ from the guess's.
  const q = localParts(new Date(at), timeZone);
  const second = Date.UTC(q.year, q.month - 1, q.day, q.hour, q.minute, q.second) - at;
  return new Date(guess - second);
}

/** The last day boundary (06:00 restaurant time) at or before `now`. */
export function dayCutoff(now: Date, timeZone: string, hour = AUTO_CLOSE_HOUR): Date {
  const p = localParts(now, timeZone);
  const today = zonedTime(p.year, p.month, p.day, hour, timeZone);
  if (today.getTime() <= now.getTime()) return today;
  return zonedTime(p.year, p.month, p.day - 1, hour, timeZone);
}
