/** Runs once when the server starts, before it serves requests. */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // The agent mode first (the env file's, else the one saved in Settings, never real under next dev):
    // it sets FACTORY_AGENT_RUNNER and FACTORY_SANDBOX_IMAGE, which the owner login and the Foreman read.
    const [{ startAgentMode }, { factoryDataDirFromEnv }] = await Promise.all([import("./server/agent-mode"), import("./server/data-dir")]);
    await startAgentMode(process.env, factoryDataDirFromEnv(process.env));
    // Agents can reach this server from their sandboxes, so it never serves unguarded beyond loopback or with real agents.
    const { ownerAuthPolicy } = await import("./server/owner-auth");
    const policy = ownerAuthPolicy(process.env);
    if (policy.mode === "refuse") {
      console.error(`software-factory: refusing to start. ${policy.reason} Set it in the env file (README "Owner login").`);
      process.exit(1);
    }
    // Connection secrets live in the Keychain on macOS; a mistyped choice would lose them at the next restart.
    const { connectionSecretsChoice, getConnectionSecrets } = await import("./server/connection-secrets");
    const secretsChoice = connectionSecretsChoice(process.env);
    if ("refuse" in secretsChoice) {
      console.error(`software-factory: refusing to start. ${secretsChoice.refuse} (README "Connections").`);
      process.exit(1);
    }
    // Each connection's values come from the env file, else the Keychain, and are handed on before the Foreman
    // starts the Assistant's process. The Foreman recovers from its checkpoint first (ADR-0009), so every Surface
    // sees the state it left off in; then Slack and Telegram attach and each connection's card says where it stands.
    const [{ getForeman }, { startFactory }, { setConnectionEnv }, { attachSlack, FAKE_FACTORY_CHANNEL }, { attachTelegram }, google, github, model, factoryClaude] = await Promise.all([
      import("./server/foreman"),
      import("./server/start-connections"),
      import("./server/connection-env"),
      import("./server/slack"),
      import("./server/telegram"),
      import("./server/google-assistant-connection"),
      import("./server/github-assistant-connection"),
      import("./server/assistant-model-connection"),
      import("./server/factory-claude-connection"),
    ]);
    await startFactory({
      env: process.env,
      secrets: getConnectionSecrets(),
      setConnectionEnv,
      foreman: getForeman,
      attachSlack: (foreman, env, { describe }) => attachSlack(foreman, env, { secrets: getConnectionSecrets(), describe }),
      attachTelegram: (foreman, env) => attachTelegram(foreman, env, { secrets: getConnectionSecrets() }),
      connectors: () => ({
        factoryClaude: factoryClaude.getFactoryClaudeConnection(),
        google: google.getGoogleAssistantConnection(),
        github: github.getGitHubAssistantConnection(),
        model: model.getAssistantModelConnection(),
      }),
      fakeSlackChannel: FAKE_FACTORY_CHANNEL,
    });
  }
}
