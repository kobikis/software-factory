/** Runs once when the server starts, before it serves requests. */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { attachSlack } = await import("./server/slack");
    await attachSlack();
  }
}
