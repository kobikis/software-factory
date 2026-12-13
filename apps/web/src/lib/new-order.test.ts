import { describe, expect, it } from "vitest";
import { parseCostCap, typedTargetRepos } from "./new-order";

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

describe("the Target Repo fields, as StartOrder gets them", () => {
  it("send one repo as the single Target Repo, as typed, as they always have", () => {
    expect(typedTargetRepos(["kobikis/example-app"])).toEqual({ targetRepo: "kobikis/example-app" });
    expect(typedTargetRepos([""])).toEqual({ targetRepo: "" });
    expect(typedTargetRepos(["kobikis/example-app", "  "])).toEqual({ targetRepo: "kobikis/example-app" });
  });

  it("send several as the Order's Target Repos, first first, leaving empty fields out", () => {
    expect(typedTargetRepos(["kobikis/api", "", " kobikis/web "])).toEqual({ targetRepos: ["kobikis/api", "kobikis/web"] });
  });
});
