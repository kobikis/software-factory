import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { sandboxNetworkView } from "@/server/sandbox-network";
import { SandboxNetwork } from "./sandbox-network";

/** The section's text, without tags, as a reader sees it. */
function shown(env: Record<string, string>): string {
  const html = renderToStaticMarkup(createElement(SandboxNetwork, { view: sandboxNetworkView(env) }));
  return html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ").trim();
}

describe("the Settings page's sandbox network", () => {
  it("shows the network locked to the gateway by default, with the hosts agents may reach", () => {
    const text = shown({});

    expect(text).toContain("Sandbox network: locked");
    expect(text).toContain("api.anthropic.com");
    expect(text).toContain("registry.npmjs.org");
    expect(text).toContain("FACTORY_SANDBOX_EGRESS_ALLOW");
  });

  it("shows the env file's own allowlist", () => {
    expect(shown({ FACTORY_SANDBOX_EGRESS_ALLOW: "api.anthropic.com crates.io" })).toMatch(/api\.anthropic\.com crates\.io Change the list/);
  });

  it('says "Sandbox network: open" with FACTORY_SANDBOX_EGRESS=open', () => {
    const text = shown({ FACTORY_SANDBOX_EGRESS: "open" });

    expect(text).toContain("Sandbox network: open");
    expect(text).toContain("can reach any host");
    expect(text).not.toContain("locked");
  });

  it("says what's wrong with a value the real runner would refuse", () => {
    expect(shown({ FACTORY_SANDBOX_EGRESS: "closed" })).toContain('Sandbox network: not valid FACTORY_SANDBOX_EGRESS="closed" is not locked or open');
  });
});
