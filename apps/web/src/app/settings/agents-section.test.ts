import type { RunningAgentMode, Settings } from "@software-factory/foreman";
import { DEFAULT_SETTINGS } from "@software-factory/foreman/client";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AgentsForm } from "./agents-section";

// Factory settings → Agents' For testing fold (README "Agents"). The e2e servers always run pretend agents
// (real ones would need Docker and GitHub), so the closed fold, with real agents saved and running,
// is checked here; agents.spec.ts checks the open one in the browser.

const REAL: RunningAgentMode = { mode: "real", sources: { mode: "settings" } };
const PRETEND: RunningAgentMode = { mode: "pretend", sources: { mode: "default" } };

function render(running: RunningAgentMode, agentMode: Settings["agentMode"]): string {
  return renderToStaticMarkup(createElement(AgentsForm, { settings: { ...DEFAULT_SETTINGS, agentMode }, running, underService: true }));
}

/** The fold: its `<details>` opening tag, and everything inside it. */
function fold(html: string): { tag: string; inside: string } {
  const match = /(<details[^>]*>)([\s\S]*?)<\/details>/.exec(html);
  expect(match, "a For testing <details>").not.toBeNull();
  return { tag: match![1]!, inside: match![2]! };
}

describe("Factory settings → Agents' For testing fold", () => {
  it("with real agents saved and running, shows real agents in a plain line and keeps the Pretend choice in a closed fold", () => {
    const html = render(REAL, "real");
    const { tag, inside } = fold(html);

    expect(html).toContain("Real agents: Claude Code in Docker, spends real money");
    expect(tag).not.toMatch(/\bopen\b/);
    expect(inside).toContain("<summary");
    expect(inside).toContain("For testing");
    expect(inside).toContain("Pretend agents: free, made-up work, for trying the factory and for tests");
    expect(inside).toMatch(/type="radio"[^>]*value="pretend"/);
    expect(inside).toMatch(/type="radio"[^>]*value="real"/);
    expect(html).not.toContain("Pretend agents are on");
  });

  it("with pretend agents running, opens the fold and says pretend agents are on", () => {
    const html = render(PRETEND, "pretend");

    expect(fold(html).tag).toMatch(/\bopen\b/);
    expect(html).toContain("Pretend agents are on: Orders get made-up work.");
  });
});

describe("Factory settings → Agents' sandbox image", () => {
  it("is no field: the factory builds its images itself", () => {
    const html = render(REAL, "real");

    expect(html).not.toMatch(/<input[^>]*font-mono/);
    expect(html).toContain("The factory builds the sandbox image each Run uses, on a base image it owns");
    expect(html).not.toContain("make image");
  });

  it("says FACTORY_SANDBOX_IMAGE wins for every Run when the env file sets it", () => {
    const html = render({ ...REAL, imageOverride: "my-debug-image:1" }, "real");

    expect(html).toContain("FACTORY_SANDBOX_IMAGE is set in the env file, so every Run uses my-debug-image:1 and the factory builds no sandbox image.");
  });
});
