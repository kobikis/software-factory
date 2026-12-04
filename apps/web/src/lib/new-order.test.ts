import { describe, expect, it } from "vitest";
import { isNewOrderKey, parseCostCap } from "./new-order";

const press = (key: string, target: unknown = { tagName: "BODY" }, change: Record<string, unknown> = {}) =>
  ({ key, target, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false, defaultPrevented: false, ...change }) as never;

describe("the N shortcut for a new Order", () => {
  it("is a plain N, in either case, outside a field", () => {
    expect(isNewOrderKey(press("n"))).toBe(true);
    expect(isNewOrderKey(press("N", { tagName: "A" }))).toBe(true);
    expect(isNewOrderKey(press("m"))).toBe(false);
  });

  it("is ignored while typing in a field", () => {
    expect(isNewOrderKey(press("n", { tagName: "INPUT" }))).toBe(false);
    expect(isNewOrderKey(press("n", { tagName: "TEXTAREA" }))).toBe(false);
    expect(isNewOrderKey(press("n", { tagName: "SELECT" }))).toBe(false);
    expect(isNewOrderKey(press("n", { tagName: "DIV", isContentEditable: true }))).toBe(false);
  });

  it("is ignored with a modifier, when held down, or when something else handled it", () => {
    expect(isNewOrderKey(press("n", undefined, { metaKey: true }))).toBe(false);
    expect(isNewOrderKey(press("n", undefined, { ctrlKey: true }))).toBe(false);
    expect(isNewOrderKey(press("n", undefined, { altKey: true }))).toBe(false);
    expect(isNewOrderKey(press("n", undefined, { repeat: true }))).toBe(false);
    expect(isNewOrderKey(press("n", undefined, { defaultPrevented: true }))).toBe(false);
  });
});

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
