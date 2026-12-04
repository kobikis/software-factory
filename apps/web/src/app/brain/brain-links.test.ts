import { describe, expect, it } from "vitest";
import { brainHref, resolveBrainLink } from "./brain-links";

describe("where a Brain page lives in the browser", () => {
  it("opens the index at /brain and a folder's index as the folder", () => {
    expect(brainHref("index.md")).toBe("/brain");
    expect(brainHref("dossiers/index.md")).toBe("/brain/dossiers");
    expect(brainHref("repos/kobikis/app.md")).toBe("/brain/repos/kobikis/app.md");
  });
});

describe("where a link on a Brain page leads", () => {
  it("leads to another Brain page, relative to the page it is on", () => {
    expect(resolveBrainLink("dossiers/index.md", "index.md")).toEqual({ url: "/brain/dossiers", external: false });
    expect(resolveBrainLink("../../dossiers/2026-12-04-x-1.md#cost", "repos/kobikis/app.md")).toEqual({
      url: "/brain/dossiers/2026-12-04-x-1.md",
      external: false,
    });
    expect(resolveBrainLink("../lessons/", "dossiers/a.md")).toEqual({ url: "/brain/lessons", external: false });
  });

  it("leads outside for web, mail and tracker links", () => {
    expect(resolveBrainLink("https://github.com/kobikis/app", "index.md")).toEqual({ url: "https://github.com/kobikis/app", external: true });
    expect(resolveBrainLink("memory://issues/3", "index.md")).toEqual({ url: "memory://issues/3", external: true });
  });

  it("leads nowhere for other schemes, absolute paths and paths outside the Brain", () => {
    expect(resolveBrainLink("javascript:alert(1)", "index.md")).toBeUndefined();
    expect(resolveBrainLink("/etc/passwd", "index.md")).toBeUndefined();
    expect(resolveBrainLink("../../package.json", "dossiers/a.md")).toBeUndefined();
  });
});
