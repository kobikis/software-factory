import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expectAccessibleInBothThemes } from "./axe";
import { inboxRows, openInboxItem } from "./inbox";
import { orderAtMergeGate } from "./order-at-merge-gate";

// The canned Retro repeats each Brain lesson its prompt lists whose title
// names the Order's repo, and proposes a Diff check rule for each such lesson
// the prompt asks it to enforce. The test plants its own two lessons in the
// e2e Brain (SF_E2E_BRAIN_PATH), named after its own repo, so other tests'
// Retros never touch them.

/**
 * Commits lesson pages into the e2e Brain as the Foreman would write them,
 * each with its recurrences. The Brain lists only what git tracks, and the
 * server commits to it meanwhile, so a commit that meets the server's lock is tried again.
 */
async function plantLessons(lessons: readonly { file: string; title: string; recurrences: number }[]) {
  const brain = process.env.SF_E2E_BRAIN_PATH!;
  for (const { file, title, recurrences } of lessons) {
    const page = ["---", "audience: everyone", "areas: all", `recurrences: ${recurrences}`, "---", `# ${title}`, "", "- Learned: 2026-11-01T09:00:00.000Z via the UI", "", "Log through src/log.ts.", ""];
    writeFileSync(join(brain, "lessons", file), page.join("\n"));
  }
  const paths = lessons.map(({ file }) => `lessons/${file}`);
  await expect(() => {
    execFileSync("git", ["add", "--", ...paths], { cwd: brain, stdio: "pipe" });
    execFileSync("git", ["-c", "user.name=e2e", "-c", "user.email=e2e@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "Plant lessons", "--", ...paths], {
      cwd: brain,
      stdio: "pipe",
    });
  }).toPass({ timeout: 10_000 });
}

test("a lesson the Retro says recurred counts up on approval, and one that recurred promoteAfter times becomes a Diff check rule PR that marks it enforced", async ({
  page,
  context,
}) => {
  // The whole Order to its close, then axe passes in both themes: past the default timeout on a loaded machine.
  test.slow();
  const id = randomUUID().slice(0, 8);
  const name = `rules-${id}`;
  const targetRepo = `kobikis/${name}`;
  const request = `Add a logger ${id}`;
  const enforcedTitle = `No console.log in ${name}`;
  const repeatedTitle = `Name the feature flag in ${name}`;
  // The server makes its Brain on first use: the Brain browser's Lessons section is there once it has.
  await page.goto("/brain/lessons");
  await expect(page.getByRole("navigation", { name: "Brain" })).toBeVisible();
  await plantLessons([
    { file: `2026-11-01-no-console-${id}.md`, title: enforcedTitle, recurrences: 3 },
    { file: `2026-11-02-name-the-flag-${id}.md`, title: repeatedTitle, recurrences: 1 },
  ]);
  const inbox = await context.newPage();
  await orderAtMergeGate(page, inbox, request, targetRepo);
  await (await openInboxItem(inbox, request, { kind: "Merge Gate" })).getByRole("button", { name: "Merge" }).click();
  await expect(page.getByTestId("order-phase")).toHaveAttribute("data-phase", "Closed", { timeout: 15_000 });

  // The repeat shows the count going up before the owner approves it.
  const repeat = await openInboxItem(inbox, `Approve a repeat of the lesson: ${repeatedTitle}`, { timeout: 15_000 });
  const repeatDiff = repeat.getByLabel(`Changes to lessons/2026-11-02-name-the-flag-${id}.md`);
  await expect(repeatDiff.locator('[data-diff="removed"]')).toContainText(["recurrences: 1"]);
  await expect(repeatDiff.locator('[data-diff="added"]')).toContainText(["recurrences: 2"]);
  await expect(repeat.getByTestId("lesson-tags")).toHaveCount(0);
  await repeat.getByRole("button", { name: "Approve" }).click();
  await expect(inboxRows(inbox, `Approve a repeat of the lesson: ${repeatedTitle}`)).toHaveCount(0);

  // The rule shows the Run Recipe change it would make.
  const rule = await openInboxItem(inbox, `Approve a Diff check rule for ${targetRepo}: ${enforcedTitle}`);
  await expect(rule.getByTestId("lesson-destination")).toContainText("Diff check rule");
  const recipeDiff = rule.getByLabel("Changes to docs/agents/run-recipe.md");
  await expect(recipeDiff.locator('[data-diff="added"]')).toContainText(["## Diff check", "- pattern no-console-log: /console\\.log\\(/ in src/**"]);
  await expectAccessibleInBothThemes(inbox);
  await rule.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByRole("list", { name: "Conversation" })).toContainText(
    new RegExp(`Opened PR #\\d+ on ${targetRepo} with the Diff check rule for the lesson "${enforcedTitle}"\\.`),
  );

  // The Brain browser shows each lesson's count, and the enforced one where it's enforced.
  await inbox.goto(`/brain/lessons/2026-11-02-name-the-flag-${id}.md`);
  await expect(inbox.getByTestId("lesson-tags")).toContainText("Recurred2 times");
  await expect(inbox.getByTestId("lesson-tags")).not.toContainText("Enforced");
  await inbox.goto(`/brain/lessons/2026-11-01-no-console-${id}.md`);
  await expect(inbox.getByRole("heading", { level: 1, name: enforcedTitle })).toBeVisible();
  await expect(inbox.getByTestId("lesson-tags")).toContainText("Recurred3 times");
  await expect(inbox.getByTestId("lesson-tags")).toContainText(`Enforcedin ${targetRepo}`);
  await expect(inbox.getByTestId("brain-page")).not.toContainText("enforced:");
  await expectAccessibleInBothThemes(inbox);
});
