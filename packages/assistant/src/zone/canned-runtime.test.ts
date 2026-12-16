import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CannedResearchRuntime } from "./canned-runtime.ts";

async function ask(text: string) {
  return new CannedResearchRuntime().research(text, () => {});
}

describe("the canned Assistant, asked to look something up", () => {
  it.each(["look up mail: invoice", "look up calendar", "look up drive: q4"])(
    "has no Gmail, Calendar or Drive of its own to look in (%s): those are MCP connections now (spec #225)",
    async (text) => {
      const answer = await ask(text);
      expect(answer).toContain("the canned Assistant looks nothing up");
      expect(answer).not.toMatch(/isn't connected/);
    },
  );

  it("still looks nothing up for anything else", async () => {
    expect(await ask("TOML parsers")).toContain("the canned Assistant looks nothing up");
  });
});

describe("the canned Assistant, asked to draft on GitHub (ADR-0015)", () => {
  it("proposes a comment on an issue or PR", async () => {
    expect(await ask("comment on octo-org/widgets#12: Thanks, the fix is in #14.")).toBe(
      'Drafted a GitHub comment; it waits for your approval in the Inbox.\n<outbound-action>{"github":{"op":"comment","repo":"octo-org/widgets","number":12,"body":"Thanks, the fix is in #14."}}</outbound-action>',
    );
  });

  it("proposes a new issue, with or without text", async () => {
    expect(await ask("open issue on octo-org/gadgets: Docs say v1 | They should say v2.")).toBe(
      'Drafted a GitHub issue; it waits for your approval in the Inbox.\n<outbound-action>{"github":{"op":"open-issue","repo":"octo-org/gadgets","title":"Docs say v1","body":"They should say v2."}}</outbound-action>',
    );
    expect(await ask("open issue on octo-org/gadgets: Docs say v1")).toContain('"title":"Docs say v1","body":""');
  });
});

describe("the canned Assistant, held by a test (ASSISTANT_CANNED_HOLD_FILE)", () => {
  it("answers only once the hold file exists, so a test decides when its Task ends", async () => {
    const holdFile = join(mkdtempSync(join(tmpdir(), "canned-hold-")), "release");
    let answer: string | undefined;
    const asked = new CannedResearchRuntime({ holdFile })
      .research("TOML parsers", () => {})
      .then((text) => (answer = text));

    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(answer).toBeUndefined();

    writeFileSync(holdFile, "");
    await asked;
    expect(answer).toContain("the canned Assistant looks nothing up");
  });
});

describe("the canned Assistant, given Attachments", () => {
  it("says which reached it: each one's name and kind, and whether its bytes arrived, so a test can tell", async () => {
    const answer = await new CannedResearchRuntime().research("What is this?", () => {}, undefined, [
      { name: "gate.png", mimeType: "image/png", kind: "image", caption: "The side gate", bytes: new Uint8Array([0x89, 0x50]) },
      { name: "memo.ogg", mimeType: "audio/ogg", kind: "audio", caption: "" },
    ]);

    expect(answer).toContain("the canned Assistant looks nothing up");
    expect(answer).toContain("Attachments received: gate.png (image, 2 bytes), memo.ogg (audio, no bytes).");
  });

  it("says nothing of Attachments when there are none", async () => {
    expect(await ask("TOML parsers")).not.toContain("Attachments received");
  });
});
