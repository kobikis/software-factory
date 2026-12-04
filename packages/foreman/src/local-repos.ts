import { ONBOARDING_FILES, repoIsOnboarded } from "./onboarding.ts";
import type { ForemanPorts } from "./ports/index.ts";
import { isLocalRepo } from "./target-repos.ts";
import { errorText } from "./text.ts";

/** Why an Order on a Local repo stops at the merge Gate, until delivering branches into the owner's repo is built. */
export const LOCAL_DELIVERY_UNSUPPORTED =
  "Delivering an Order's work is not yet supported for local repos, so this Order stops at the merge Gate. Its Integration Branch is in the factory's own clone.";

/**
 * Gets a Local repo ready for a new Order: its clone is refreshed from the
 * owner's folder (the committed default branch only), and it must already be
 * onboarded by hand, since Onboarding isn't supported for local repos yet.
 * A GitHub repo needs nothing here.
 */
export async function readyLocalRepo(
  ports: Pick<ForemanPorts, "localRepos" | "brainStore" | "repoHost">,
  targetRepo: string,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: string }> {
  if (!isLocalRepo(targetRepo)) return { ok: true };
  try {
    await ports.localRepos.refresh(targetRepo);
  } catch (error) {
    return { ok: false, error: `Couldn't refresh the factory's clone of ${targetRepo}: ${errorText(error)}` };
  }
  let onboarded: boolean;
  try {
    onboarded = await repoIsOnboarded(ports, targetRepo);
  } catch (error) {
    return { ok: false, error: `Couldn't tell whether ${targetRepo} is onboarded: ${errorText(error)}` };
  }
  if (onboarded) return { ok: true };
  const files = Object.values(ONBOARDING_FILES).join(", ");
  return {
    ok: false,
    error: `${targetRepo} isn't onboarded, and Onboarding is not yet supported for local repos. Commit these files to its default branch by hand first: ${files}.`,
  };
}
