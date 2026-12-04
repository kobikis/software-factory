import { describe, expect, it } from "vitest";
import { parseCostCap } from "./new-order";

describe("the New Order dialog's cost cap", () => {
  it("is optional: left empty, the Order keeps the default cap", () => {
    expect(parseCostCap("")).toEqual({ ok: true, capUsd: undefined });
    expect(parseCostCap("   ")).toEqual({ ok: true, capUsd: undefined });
  });

  it("takes dollars, with or without the sign", () => {
    expect(parseCostCap("20")).toEqual({ ok: true, capUsd: 20 });
    expect(parseCostCap(" $12.50 ")).toEqual({ ok: true, capUsd: 12.5 });
  });

  it("refuses anything but a positive amount", () => {
    const refused = { ok: false, error: "The cost cap must be a positive dollar amount, like $20." };
    expect(parseCostCap("0")).toEqual(refused);
    expect(parseCostCap("-5")).toEqual(refused);
    expect(parseCostCap("twenty")).toEqual(refused);
    expect(parseCostCap("$")).toEqual(refused);
  });
});
