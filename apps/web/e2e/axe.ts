import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

export const THEMES = ["dark", "light"] as const;

/**
 * Runs axe on the page as it is now, in the dark and then the light theme
 * (the system setting, which the UI follows), and fails on any serious or
 * critical violation, listing each with the elements it found. Open the page
 * and wait for its content first; the page's theme is left on light. The
 * pointer is moved off the page's controls first (to the sidebar's top
 * corner), so a button left hovered by the last click, or one that rendered
 * under the pointer since, isn't measured in its hover colours.
 */
export async function expectAccessibleInBothThemes(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  for (const colorScheme of THEMES) {
    await page.emulateMedia({ colorScheme });
    // Let colour transitions settle before axe measures contrast.
    await page.waitForTimeout(300);
    const { violations } = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"])
      // Toasts come and go with other tests' events; they aren't part of the page.
      .exclude("[data-sonner-toaster]")
      .analyze();
    const serious = violations
      .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
      .map((violation) => ({
        rule: violation.id,
        impact: violation.impact,
        help: violation.help,
        targets: violation.nodes.map((node) => `${node.target.join(" ")}: ${node.failureSummary ?? ""}`),
      }));
    expect(serious, `axe found serious or critical violations in the ${colorScheme} theme of ${page.url()}`).toEqual([]);
  }
}
