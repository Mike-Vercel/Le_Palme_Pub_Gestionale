import { describe, expect, it } from "vitest";
import { dayCutoff, zonedTime } from "../src/day-close";

const ROME = "Europe/Rome";

describe("chiusura automatica alle 6", () => {
  it("06:00 a Roma in inverno e in estate", () => {
    expect(zonedTime(2026, 12, 5, 6, ROME).toISOString()).toBe("2026-12-05T05:00:00.000Z");
    expect(zonedTime(2026, 7, 5, 6, ROME).toISOString()).toBe("2026-07-05T04:00:00.000Z");
  });

  it("prima delle 6 la giornata è ancora quella di ieri", () => {
    // 05 dicembre, 01:30 a Roma: il confine è il 04 alle 06:00.
    expect(dayCutoff(new Date("2026-12-05T00:30:00Z"), ROME).toISOString()).toBe("2026-12-04T05:00:00.000Z");
    // 05 dicembre, 06:10 a Roma: il confine è oggi alle 06:00.
    expect(dayCutoff(new Date("2026-12-05T05:10:00Z"), ROME).toISOString()).toBe("2026-12-05T05:00:00.000Z");
    // Esattamente le 06:00.
    expect(dayCutoff(new Date("2026-12-05T05:00:00Z"), ROME).toISOString()).toBe("2026-12-05T05:00:00.000Z");
  });

  it("cambio di mese e notti del cambio d'ora", () => {
    expect(dayCutoff(new Date("2027-01-01T02:00:00Z"), ROME).toISOString()).toBe("2026-12-31T05:00:00.000Z");
    // 28 marzo 2027: alle 02:00 si va alle 03:00 (ora legale).
    expect(dayCutoff(new Date("2027-03-28T05:00:00Z"), ROME).toISOString()).toBe("2027-03-28T04:00:00.000Z");
    expect(dayCutoff(new Date("2027-03-28T03:00:00Z"), ROME).toISOString()).toBe("2027-03-27T05:00:00.000Z");
    // 31 ottobre 2027: alle 03:00 si torna alle 02:00 (ora solare).
    expect(dayCutoff(new Date("2027-10-31T06:00:00Z"), ROME).toISOString()).toBe("2027-10-31T05:00:00.000Z");
    expect(dayCutoff(new Date("2027-10-31T03:00:00Z"), ROME).toISOString()).toBe("2027-10-30T04:00:00.000Z");
  });
});
