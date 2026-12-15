import { forgetRetiredConnectionSecrets, retiredGoogleGrantNotice, type ConnectionChangeReason, type ConnectionSecrets, type Foreman } from "@software-factory/foreman";
import { recordConnection, type Env } from "./connection-changes";
import { effectiveEnv, resolveConnections, slackState, telegramState, type ResolvedConnections, type TelegramStateFacts } from "./connections";
import type { SlackAttachment } from "./slack";

/** A connection's server side, which reports its card's state. */
interface ReportsState {
  report(reason: ConnectionChangeReason): Promise<void>;
}

export interface FactoryStart {
  /** The env file's values. */
  readonly env: Env;
  readonly secrets: ConnectionSecrets;
  /** Hands the env with connection values filled in to whatever starts processes with it (the Assistant's launcher). */
  readonly setConnectionEnv: (env: Env) => void;
  /**
   * Builds the Foreman (or finds the one built), whose Assistant process
   * starts at once: called only once the connection env is set, so the
   * Assistant's first process already has its Keychain values.
   */
  readonly foreman: () => Foreman;
  /** Attaches the Slack Surface with the env's Slack values; `describe` asks Slack who it is, for the card. */
  readonly attachSlack: (foreman: Foreman, env: Env, options: { readonly describe: boolean }) => Promise<SlackAttachment>;
  /** Starts the Telegram bot with the env's Telegram token, if any (README "Telegram"). */
  readonly attachTelegram?: (foreman: Foreman, env: Env) => Promise<TelegramStateFacts>;
  /**
   * The connections' server sides that report their own state: Claude for the
   * factory, and the Assistant's (GitHub, the model), which follow the
   * Assistant from then on.
   */
  readonly connectors: (foreman: Foreman) => {
    readonly factoryClaude?: ReportsState;
    readonly github?: ReportsState;
    readonly model: ReportsState;
  };
  /** The fake Slack's factory channel, with FACTORY_FAKE_SLACK=1. */
  readonly fakeSlackChannel?: string;
}

/**
 * Starts the factory with its connections (README "Connections"): deletes
 * what the retired Google for the Assistant kept (spec #225), telling the
 * owner once, as an Assistant notice, when that was a grant, works out
 * each connection's values (the env file first, then the Keychain) and hands
 * them on before anything uses them; only then builds the Foreman, whose
 * Assistant process starts with them. It waits for the Assistant to say what
 * it reads and runs, attaches the Slack Surface and the Telegram bot, and records each card's
 * state (reason `start`), which never claims more than the Assistant says.
 */
export async function startFactory(start: FactoryStart): Promise<Foreman> {
  // Once per start, and harmless when there is nothing left: one it can't delete it tries again next time.
  const { deleted: retired } = await forgetRetiredConnectionSecrets(start.secrets);
  const resolved: ResolvedConnections = await resolveConnections(start.env, start.secrets);
  const env = effectiveEnv(start.env, resolved);
  start.setConnectionEnv(env);
  const foreman = start.foreman();
  await foreman.ready();
  // The Assistant's process started with the Foreman: what it says it reads is what the GitHub card shows.
  await foreman.refreshAssistantGitHub();
  const { factoryClaude, github, model } = start.connectors(foreman);
  await factoryClaude?.report("start");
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
  const telegram = (await start.attachTelegram?.(foreman, env)) ?? {};
  await recordConnection(foreman, telegramState(resolved.telegram, telegram), "start");
  await github?.report("start");
  await model.report("start");
  // Told once, when the grant was deleted, once the Surfaces are attached. The factory never revokes it at
  // Google: that can also sign out the Google MCP connections on the same Google Cloud project.
  const grantNotice = retiredGoogleGrantNotice(retired);
  if (grantNotice !== undefined) await foreman.postAssistantNotice(grantNotice);
  return foreman;
}
