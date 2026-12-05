import { KeychainConnectionSecrets } from "@software-factory/secret-store-keychain";
import { InMemoryConnectionSecrets } from "@software-factory/foreman/fakes";
import type { ConnectionSecrets, Foreman } from "@software-factory/foreman";
import { setConnectionEnv } from "./connection-env";
import { connectionStates, effectiveEnv, reportConnections, resolveConnections } from "./connections";
import { readGoogleFacts } from "./google-assistant";
import { attachSlack, FAKE_FACTORY_CHANNEL } from "./slack";

const holder = globalThis as typeof globalThis & { __softwareFactoryConnectionSecrets?: ConnectionSecrets };

/**
 * Where connection secrets are kept (README "Connections"):
 * FACTORY_CONNECTION_SECRETS=keychain, the default on macOS, keeps them in
 * the login Keychain; `memory` keeps them in memory only, so a restart
 * forgets them (the end-to-end tests use it, and so does any other platform).
 */
export function getConnectionSecrets(): ConnectionSecrets {
  if (holder.__softwareFactoryConnectionSecrets) return holder.__softwareFactoryConnectionSecrets;
  const choice = process.env.FACTORY_CONNECTION_SECRETS?.trim() || (process.platform === "darwin" ? "keychain" : "memory");
  if (choice !== "keychain" && choice !== "memory") {
    console.error(`Ignoring FACTORY_CONNECTION_SECRETS=${choice}: use keychain or memory. Keeping connection secrets in memory.`);
  }
  holder.__softwareFactoryConnectionSecrets = choice === "keychain" ? new KeychainConnectionSecrets() : new InMemoryConnectionSecrets();
  return holder.__softwareFactoryConnectionSecrets;
}

/**
 * At start: works out each connection's values (the env file first, then the
 * Keychain), gives them to what uses them (the Slack Surface now, the
 * Assistant's process when it starts), and tells the Foreman each
 * connection's state.
 */
export async function startConnections(foreman: Foreman): Promise<void> {
  const resolved = await resolveConnections(process.env, getConnectionSecrets());
  const env = effectiveEnv(process.env, resolved);
  setConnectionEnv(env);
  const slack = await attachSlack(env, { secrets: getConnectionSecrets(), describe: resolved.slack.source === "keychain" });
  const assistantConnectors = foreman.assistantConnectors();
  await reportConnections(
    foreman,
    connectionStates(resolved, {
      fakeSlackChannel: FAKE_FACTORY_CHANNEL,
      ...(slack.problem !== undefined && { slackProblem: slack.problem }),
      ...(slack.details !== undefined && { slackDetails: slack.details }),
      google: { ...(await readGoogleFacts(getConnectionSecrets())), ...(assistantConnectors !== undefined && { assistantConnectors }) },
    }),
  );
  // From now on the Google card follows the Assistant: it needs attention once Google refuses the Assistant's token.
  const { getGoogleAssistantConnection } = await import("./google-assistant-connection");
  await getGoogleAssistantConnection().report();
}
