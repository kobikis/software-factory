/** Runs once when the server starts, before it serves requests. */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // Agents can reach this server from their sandboxes, so it never serves unguarded beyond loopback or with real agents.
    const { ownerAuthPolicy } = await import("./server/owner-auth");
    const policy = ownerAuthPolicy(process.env);
    if (policy.mode === "refuse") {
      console.error(`software-factory: refusing to start. ${policy.reason} Set it in the env file (README "Owner login").`);
      process.exit(1);
    }
    // The Foreman recovers from its checkpoint first (ADR-0009), so every Surface sees the state it left off in.
    const { getForeman } = await import("./server/foreman");
    await getForeman().ready();
    // Each connection's values come from the env file, else the Keychain; Slack attaches with them.
    const { startConnections } = await import("./server/start-connections");
    await startConnections(getForeman());
  }
}
