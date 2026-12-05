import { sandboxEgressFromEnv } from "@software-factory/agent-runner-sandcastle";

type Env = Readonly<Record<string, string | undefined>>;

/** How agent sandboxes reach the network, as the Settings page shows it (README "Sandbox network"). */
export type SandboxNetworkView =
  | { readonly mode: "locked"; readonly allow: readonly string[] }
  | { readonly mode: "open" }
  | { readonly mode: "invalid"; readonly problem: string };

/** The env file's FACTORY_SANDBOX_EGRESS and FACTORY_SANDBOX_EGRESS_ALLOW, or what's wrong with them (the real runner refuses to start then). */
export function sandboxNetworkView(env: Env = process.env): SandboxNetworkView {
  try {
    const egress = sandboxEgressFromEnv(env);
    return egress.mode === "open" ? { mode: "open" } : { mode: "locked", allow: egress.allow };
  } catch (error) {
    return { mode: "invalid", problem: error instanceof Error ? error.message : String(error) };
  }
}
