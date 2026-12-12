import { networkInterfaces } from "node:os";
import { drainText, type DrainView } from "@software-factory/foreman/client";
import { ownerSessionValue } from "@software-factory/foreman/owner-session";
import { selectBindAddress, type NetworkInterfaces } from "./bind-address.ts";

/**
 * `npm run restart:drain`: asks the running factory to restart when idle.
 * It sends the Foreman's Drain command (or CancelDrain with `--cancel`) to
 * the factory's local API, where the service listens (FACTORY_BIND,
 * FACTORY_PORT), logged in as the owner with the session cookie the browser
 * gets from FACTORY_OWNER_TOKEN. The factory then starts no new Run or
 * Assistant Task, and exits once none is at work; launchd starts it again.
 */

export type DrainRequestResult = { readonly ok: true; readonly message: string } | { readonly ok: false; readonly error: string };

type Env = Readonly<Record<string, string | undefined>>;

/** The `KEY=value` lines of the owner's env file (shell syntax, as run.sh sources it): quotes and `export ` dropped, comments skipped. */
export function envFileValues(text: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!match) continue;
    const raw = match[2]!.trim();
    const quoted = /^(["'])(.*)\1$/.exec(raw);
    values[match[1]!] = quoted ? quoted[2]! : raw;
  }
  return values;
}

/** Sends Drain (or CancelDrain) to the factory on this Mac and says what came of it. Never throws. */
export async function requestDrain(
  env: Env,
  options: { readonly cancel?: boolean; readonly interfaces?: NetworkInterfaces; readonly fetch?: typeof fetch } = {},
): Promise<DrainRequestResult> {
  const bind = selectBindAddress(env.FACTORY_BIND, options.interfaces ?? networkInterfaces());
  if (!bind.ok) return { ok: false, error: bind.reason };
  const host = bind.host.includes(":") ? `[${bind.host}]` : bind.host;
  const url = `http://${host}:${env.FACTORY_PORT?.trim() || "3000"}`;
  const token = env.FACTORY_OWNER_TOKEN?.trim();
  let response: Response;
  try {
    response = await (options.fetch ?? fetch)(`${url}/api/commands`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token && { Cookie: `sf_owner=${ownerSessionValue(token)}` }) },
      // Its own origin, which Drain and CancelDrain take beside the web UI's: the owner's CLI on this Mac.
      body: JSON.stringify({ type: options.cancel ? "CancelDrain" : "Drain", from: "cli" }),
    });
  } catch (error) {
    return { ok: false, error: `Couldn't reach the factory at ${url}: ${error instanceof Error ? error.message : String(error)}` };
  }
  let answer: { ok?: unknown; error?: unknown; drain?: DrainView };
  try {
    answer = (await response.json()) as typeof answer;
  } catch {
    return { ok: false, error: `The factory at ${url} answered ${response.status} without JSON.` };
  }
  if (answer.ok !== true) return { ok: false, error: typeof answer.error === "string" ? answer.error : `The factory at ${url} answered ${response.status}.` };
  if (options.cancel) return { ok: true, message: "Restart cancelled: work starts again." };
  const drain = answer.drain;
  if (drain === undefined) return { ok: true, message: "The factory took the restart." };
  // What the Restart section on Factory settings says, word for word.
  return { ok: true, message: drain.restarting ? drainText(drain) : `${drainText(drain)} No new work starts meanwhile. Cancel with npm run restart:drain -- --cancel.` };
}
