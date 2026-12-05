import { describe, expect, it } from "vitest";
import { createOneTimeCode, ONE_TIME_CODE_MINUTES, ONE_TIME_CODE_WRONG_TRIES, PAIRING_CODE, SIX_DIGITS, type OneTimeCodeFormat } from "./one-time-code";

function codes(format: OneTimeCodeFormat, planted?: string) {
  let clock = Date.parse("2026-12-04T10:00:00Z");
  const code = createOneTimeCode({ format, now: () => clock, ...(planted !== undefined && { newCode: () => planted }) });
  return { code, later: (ms: number) => void (clock += ms) };
}

describe("a one-time code", () => {
  it("is six random digits for a Slack claim, and two groups of four unmistakable characters for Telegram pairing", () => {
    for (let i = 0; i < 20; i++) {
      expect(codes(SIX_DIGITS).code.start().code).toMatch(/^\d{6}$/);
      expect(codes(PAIRING_CODE).code.start().code).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    }
  });

  it("works once, for ten minutes from when it was made", () => {
    const { code, later } = codes(SIX_DIGITS, "482913");
    expect(code.start()).toEqual({ code: "482913", expiresAt: "2026-12-04T10:10:00.000Z" });
    expect(ONE_TIME_CODE_MINUTES).toBe(10);

    expect(code.redeem("482913")).toBe(true);
    expect(code.redeem("482913")).toBe(false);

    code.start();
    later(ONE_TIME_CODE_MINUTES * 60_000);
    expect(code.redeem("482913")).toBe(false);
    expect(code.pending()).toBe(false);
  });

  it(`is void after ${ONE_TIME_CODE_WRONG_TRIES} wrong tries, so it can't be worked out by trying`, () => {
    const { code } = codes(SIX_DIGITS, "482913");
    code.start();
    for (let i = 0; i < ONE_TIME_CODE_WRONG_TRIES - 1; i++) expect(code.redeem("000000")).toBe(false);
    expect(code.pending()).toBe(true);
    expect(code.redeem("000000")).toBe(false);

    expect(code.pending()).toBe(false);
    expect(code.redeem("482913")).toBe(false);
  });

  it("takes a Telegram code however it was typed: spaces, dashes, lower case", () => {
    const { code } = codes(PAIRING_CODE, "K7QX-M2PD");
    code.start();
    expect(code.redeem(" k7qx m2-pd ")).toBe(true);
  });

  it("takes a Slack code with spaces around it, and nothing that only looks like it", () => {
    const { code } = codes(SIX_DIGITS, "482913");
    code.start();
    expect(code.redeem("48291")).toBe(false);
    expect(code.redeem("4829130")).toBe(false);
    expect(code.redeem(" 482913 ")).toBe(true);
  });

  it("is replaced by a new one, and gone once cancelled", () => {
    let next = ["111111", "222222", "333333"];
    const code = createOneTimeCode({ format: SIX_DIGITS, newCode: () => next.shift()! });
    code.start();
    code.start();
    expect(code.redeem("111111")).toBe(false);
    expect(code.redeem("222222")).toBe(true);
    code.start();
    code.cancel();
    expect(code.redeem("333333")).toBe(false);
    next = [];
  });

  it("says why a try was refused: none open, wrong with the tries left, voided on the last wrong try, expired", () => {
    let clock = 0;
    const code = createOneTimeCode({ format: SIX_DIGITS, now: () => clock, newCode: () => "482913" });
    expect(code.attempt("482913")).toEqual({ ok: false, why: "none" });
    code.start();
    expect(code.attempt("000001")).toEqual({ ok: false, why: "wrong", triesLeft: ONE_TIME_CODE_WRONG_TRIES - 1 });
    for (let tries = 2; tries < ONE_TIME_CODE_WRONG_TRIES; tries += 1) code.attempt("000001");
    expect(code.attempt("000001")).toEqual({ ok: false, why: "voided" });
    expect(code.attempt("482913")).toEqual({ ok: false, why: "none" });
    code.start();
    clock += ONE_TIME_CODE_MINUTES * 60_000;
    expect(code.attempt("482913")).toEqual({ ok: false, why: "expired" });
    code.start();
    expect(code.attempt("482913")).toEqual({ ok: true });
  });
});
