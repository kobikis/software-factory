import type { CommandResult, ForemanCommand } from "@software-factory/foreman";

/** Sends a command to the Foreman and returns its answer. Results reach the page through the event stream. */
export async function sendCommand(command: ForemanCommand): Promise<CommandResult> {
  try {
    const response = await fetch("/api/commands", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(command),
    });
    return (await response.json()) as CommandResult;
  } catch {
    return { ok: false, error: "Couldn't reach the Foreman." };
  }
}
