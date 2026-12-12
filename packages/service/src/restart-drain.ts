import { createHmac } from "node:crypto";
import { networkInterfaces } from "node:os";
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

/** The owner's session cookie value, as apps/web's owner-auth makes it: an HMAC keyed by the token, never the token. */
export function ownerSessionCookie(token: string): string {
  return createHmac("sha256", token).update("software-factory owner session v1").digest("hex");
}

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

interface DrainView {
  readonly runs: number;
  readonly assistantTasks: number;
  readonly localTests: number;
  readonly restarting?: true;
}

function count(n: number, noun: string, nouns = `${noun}s`): string {
  return `${n} ${n === 1 ? noun : nouns}`;
}

function waitingFor(drain: DrainView): string {
  const parts = [
    ...(drain.runs > 0 ? [count(drain.runs, "Run")] : []),
    ...(drain.assistantTasks > 0 ? [count(drain.assistantTasks, "Assistant Task")] : []),
    ...(drain.localTests > 0 ? [count(drain.localTests, "local tests run")] : []),
  ];
  return parts.length <= 1 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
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
      headers: { "Content-Type": "application/json", ...(token && { Cookie: `sf_owner=${ownerSessionCookie(token)}` }) },
      body: JSON.stringify({ type: options.cancel ? "CancelDrain" : "Drain", from: "ui" }),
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
  if (!drain || drain.restarting) return { ok: true, message: "Nothing is at work, so the factory restarts now. It is back in about 10 seconds." };
  return {
    ok: true,
    message: `The factory restarts once the work in flight is done (${waitingFor(drain)}). No new work starts meanwhile. Cancel with npm run restart:drain -- --cancel.`,
  };
}
