import type { CommandResult, ForemanCommand } from "@software-factory/foreman";
import { showToast } from "@/lib/show-toast";
import { commandToast } from "@/lib/toasts";

/**
 * Sends a command to the Foreman and returns its answer, with a toast saying
 * whether it worked. Results reach the page through the event stream.
 */
export async function sendCommand(command: ForemanCommand): Promise<CommandResult> {
  const result = await post(command);
  showToast(commandToast(command, result));
  return result;
}

async function post(command: ForemanCommand): Promise<CommandResult> {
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
