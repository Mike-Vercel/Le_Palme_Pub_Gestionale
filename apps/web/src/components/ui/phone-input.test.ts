import { phone } from "@lepalme/validation";
import { describe, expect, it } from "vitest";
import { splitPhone } from "./phone-input";

describe("phone with prefix", () => {
  it("splits the prefix from the number", () => {
    expect(splitPhone("+39 333 1234567")).toEqual({ dial: "+39", national: "333 1234567" });
    expect(splitPhone("+393331234567")).toEqual({ dial: "+39", national: "3331234567" });
    expect(splitPhone("0086 138 0013 8000")).toEqual({ dial: "+86", national: "138 0013 8000" });
    expect(splitPhone("+378 0549 123456")).toEqual({ dial: "+378", national: "0549 123456" });
    expect(splitPhone("3331234567")).toEqual({ dial: "+39", national: "3331234567" });
  });

  it("produces numbers the checkout accepts", () => {
    expect(phone.parse("+39 333 1234567")).toBe("+393331234567");
    expect(phone.parse("+86 138 0013 8000")).toBe("+8613800138000");
    expect(phone.safeParse("+39 12").success).toBe(false);
  });
});
