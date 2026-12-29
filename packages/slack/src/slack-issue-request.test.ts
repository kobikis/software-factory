import type { InboxItem } from "@software-factory/foreman";
import { describe, expect, it } from "vitest";
import { blocksText } from "./fakes.ts";
import { renderInboxItem } from "./render.ts";

const item: Extract<InboxItem, { kind: "IssueRequest" }> = {
  id: "i1",
  openedAt: "2026-12-29T10:00:00.000Z",
  kind: "IssueRequest",
  title: "File 8 issues in kobikis/turncall for Ticket #584: Follow-ups",
  orderId: "o1",
  ticketId: "584",
  runId: "r1",
  targetRepo: "kobikis/turncall",
  issues: Array.from({ length: 8 }, (_, index) => ({ title: `Follow-up ${index + 1}`, body: `${"Why it matters. ".repeat(75)}End of ${index + 1}.`, labels: ["needs-triage"] })),
};

describe("issues to file, in Slack", () => {
  it("shows every issue whole, so the owner approves only what they read", () => {
    const { blocks, text } = renderInboxItem(item);

    const said = blocksText(blocks);
    for (const issue of item.issues) {
      expect(said).toContain(issue.title);
      expect(said).toContain(issue.body);
    }
    expect(said).toContain("anyone who can read the repo can read them");
    expect(said).toContain("needs-triage");
    expect(text).toContain("File them opens the issues exactly as shown");
    // Slack takes at most 50 blocks a message.
    expect(blocks.length).toBeLessThanOrEqual(50);
    expect(JSON.stringify(blocks)).toContain("Don't file");
  });
});
