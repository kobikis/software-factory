import { expect, type Locator } from "@playwright/test";

// The "For testing" fold (components/ui/for-testing-fold.tsx): a native <details> holding a choice that
// exists for trying the factory and for tests (Pretend agents, the Assistant's Canned runtime).

/** The For testing fold in `scope`. */
export function forTestingFold(scope: Locator): Locator {
  return scope.locator("details").filter({ has: scope.page().getByText("For testing", { exact: true }) });
}

/** Opens the For testing fold in `scope`, if it isn't open already. */
export async function openForTesting(scope: Locator): Promise<void> {
  const fold = forTestingFold(scope);
  if ((await fold.getAttribute("open")) === null) await fold.getByText("For testing", { exact: true }).click();
  await expect(fold).toHaveAttribute("open", "");
}
