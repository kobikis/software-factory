import type { ConnectionChangeReason, ConnectionSecrets, Foreman } from "@software-factory/foreman";
import { recordConnection, type Env } from "./connection-changes";
import { effectiveEnv, resolveConnections, slackState, type ResolvedConnections } from "./connections";
import type { SlackAttachment } from "./slack";

/** A connection's server side, which reports its card's state. */
interface ReportsState {
  report(reason: ConnectionChangeReason): Promise<void>;
}

export interface FactoryStart {
  /** The env file's values. */
  readonly env: Env;
  readonly secrets: ConnectionSecrets;
  /** Hands the env with connection values filled in to whatever reads it when it starts something (new Runs, the Supervisor). */
  readonly setConnectionEnv: (env: Env) => void;
  /** Builds the Foreman (or finds the one built): called only once the connection env is set. */
  readonly foreman: () => Foreman;
  /** Attaches the Slack Surface with the env's Slack values; `describe` asks Slack who it is, for the card. */
  readonly attachSlack: (foreman: Foreman, env: Env, options: { readonly describe: boolean }) => Promise<SlackAttachment>;
  /** The connections' server sides that report their own state: Claude for the factory, and Codex. */
  readonly connectors: (foreman: Foreman) => { readonly factoryClaude?: ReportsState; readonly codex?: ReportsState };
  /** The fake Slack's factory channel, with FACTORY_FAKE_SLACK=1. */
  readonly fakeSlackChannel?: string;
}

/**
 * Starts the factory with its connections (README "Connections"): works out
 * each connection's values (the env file first, then the Keychain) and hands
 * them on before anything uses them; only then builds the Foreman. It
 * attaches the Slack Surface and records each card's state (reason `start`).
 * The Assistant's connections moved to kobikis/qbot (spec #275): their
 * Keychain entries are left alone, never read or deleted here.
 */
export async function startFactory(start: FactoryStart): Promise<Foreman> {
  const resolved: ResolvedConnections = await resolveConnections(start.env, start.secrets);
  const env = effectiveEnv(start.env, resolved);
  start.setConnectionEnv(env);
  const foreman = start.foreman();
  await foreman.ready();
  const { factoryClaude, codex } = start.connectors(foreman);
  await factoryClaude?.report("start");
  await codex?.report("start");
  const slack = await start.attachSlack(foreman, env, { describe: resolved.slack.source === "keychain" });
  await recordConnection(
    foreman,
    slackState(resolved, {
      ...(start.fakeSlackChannel !== undefined && { fakeSlackChannel: start.fakeSlackChannel }),
      ...(slack.problem !== undefined && { slackProblem: slack.problem }),
      ...(slack.details !== undefined && { slackDetails: slack.details }),
      ...(slack.ownerName !== undefined && { ownerName: slack.ownerName }),
    }),
    "start",
  );
  return foreman;
}
