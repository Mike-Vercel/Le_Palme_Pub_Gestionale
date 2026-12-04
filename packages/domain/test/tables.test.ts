import { describe, expect, it } from "vitest";
import { can } from "../src/permissions";
import { nextTableLabel, tableDisplayName } from "../src/tables";

describe("tables", () => {
  it("numbers a new table after the highest numbered one", () => {
    expect(nextTableLabel([])).toBe("1");
    expect(nextTableLabel(["1", "2", "3", "4", "5", "6", "7", "8", "9", "10"])).toBe("11");
    expect(nextTableLabel(["1", "7", "3"])).toBe("8");
    // Named tables do not count; numbers padded or spaced still do.
    expect(nextTableLabel(["Bancone", "12 bis", " 04 "])).toBe("5");
  });

  it("names the table with its room", () => {
    expect(tableDisplayName("Le Palme", "5")).toBe("Le Palme · Tavolo 5");
  });

  it("lets the owner, not the waiters, change rooms and tables", () => {
    expect(can("ADMIN", "tables:manage")).toBe(true);
    expect(can("SUPER_ADMIN", "tables:manage")).toBe(true);
    expect(can("STAFF", "tables:manage")).toBe(false);
  });
});
