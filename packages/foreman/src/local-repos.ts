import type { ForemanPorts } from "./ports/index.ts";
import { isLocalRepo } from "./target-repos.ts";
import { errorText } from "./text.ts";

/**
 * Gets a Local repo ready for a new Order: its clone is refreshed from the
 * owner's folder (the committed default branch only). One that isn't
 * onboarded yet goes through Onboarding like any repo, delivered as a branch.
 * A GitHub repo needs nothing here.
 */
export async function readyLocalRepo(
  ports: Pick<ForemanPorts, "localRepos">,
  targetRepo: string,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly error: string }> {
  if (!isLocalRepo(targetRepo)) return { ok: true };
  try {
    await ports.localRepos.refresh(targetRepo);
  } catch (error) {
    return { ok: false, error: `Couldn't refresh the factory's clone of ${targetRepo}: ${errorText(error)}` };
  }
  return { ok: true };
}
