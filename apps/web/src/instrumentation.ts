/** Runs once when the server starts, before it serves requests. */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    // The Foreman recovers from its checkpoint first (ADR-0009), so every Surface sees the state it left off in.
    const { getForeman } = await import("./server/foreman");
    await getForeman().ready();
    const { attachSlack } = await import("./server/slack");
    await attachSlack();
  }
}
