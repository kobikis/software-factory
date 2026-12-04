import { readFile } from "node:fs/promises";
import { SANDBOX_DOCKERFILE, SKILLS_PLUGIN } from "@software-factory/foreman";
import { describe, expect, it } from "vitest";

const DOCKERFILE = new URL("../sandbox/Dockerfile", import.meta.url);

describe("the factory's sandbox image", () => {
  it("is the template Onboarding gives every Target Repo", async () => {
    expect(await readFile(DOCKERFILE, "utf8")).toBe(SANDBOX_DOCKERFILE);
  });

  it("has Playwright with Chromium and its system libraries, as root, for the Verifier's throwaway scripts", () => {
    const lines = SANDBOX_DOCKERFILE.split("\n");
    const user = lines.findIndex((line) => line.startsWith("USER "));
    const playwright = lines.findIndex((line) => line.includes("playwright install --with-deps chromium"));

    expect(SANDBOX_DOCKERFILE).toMatch(/ENV PLAYWRIGHT_BROWSERS_PATH=\/ms-playwright/);
    expect(SANDBOX_DOCKERFILE).toMatch(/npm install -g playwright@\d+\.\d+\.\d+/);
    expect(playwright).toBeGreaterThan(-1);
    expect(playwright).toBeLessThan(user);
  });

  it("installs Matt Pocock's skills plugin for the agent user, after Claude Code", () => {
    const lines = SANDBOX_DOCKERFILE.split("\n");
    const claude = lines.findIndex((line) => line.includes("claude.ai/install.sh"));
    const plugin = lines.findIndex((line) => line.includes(`claude plugin install ${SKILLS_PLUGIN}@mattpocock`));
    const user = lines.findIndex((line) => line.startsWith("USER "));

    expect(SANDBOX_DOCKERFILE).toContain("claude plugin marketplace add mattpocock/skills");
    expect(user).toBeGreaterThan(-1);
    expect(claude).toBeGreaterThan(user);
    expect(plugin).toBeGreaterThan(claude);
  });
});
