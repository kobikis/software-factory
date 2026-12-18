import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CannedResearchRuntime } from "./canned-runtime.ts";
import type { RecalledNote } from "./runtime.ts";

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

describe("the canned Assistant, asked to recall the owner's notes (Ticket #241)", () => {
  const recall = (text: string, recallNotes?: (query: string) => Promise<readonly RecalledNote[]>) =>
    new CannedResearchRuntime().research(text, () => {}, { recall: async () => [], ...(recallNotes !== undefined && { recallNotes }) });

  it("looks the words up through the Task's recallNotes and answers with each note's title, text and attachment names", async () => {
    const asked: string[] = [];
    const answer = await recall("recall notes: gate code", async (query) => {
      asked.push(query);
      return [
        {
          title: "Gate code",
          body: "It's 4512, then #.",
          attachments: [
            { name: "keypad.png", kind: "image", mimeType: "image/png", caption: "the keypad", bytes: new Uint8Array([1]) },
            { name: "how.mp3", kind: "audio", mimeType: "audio/mpeg", caption: "" },
          ],
        },
        { title: "Old gate", body: "Was 1111.", attachments: [] },
      ];
    });
    expect(asked).toEqual(["gate code"]);
    expect(answer).toBe(
      [
        "Your notes matching \"gate code\" (2):",
        "• Gate code",
        "It's 4512, then #.",
        "Attachments: keypad.png (image, the keypad), how.mp3 (audio)",
        "• Old gate",
        "Was 1111.",
      ].join("\n"),
    );
  });

  it("says when no note matches", async () => {
    expect(await recall("Recall notes: passport", async () => [])).toBe('Your notes matching "passport": none.');
  });

  it.each(["note_recall: lunch menu", "recall notes lunch menu", "recall note: lunch menu", "Note recall: lunch menu"])(
    "takes the cue however the owner words it: %s (Ticket #246)",
    async (text) => {
      const asked: string[] = [];
      const answer = await recall(text, async (query) => {
        asked.push(query);
        return [{ title: "Lunch place", body: "Menu: [Luigi's](https://example.com/menu)", attachments: [] }];
      });
      expect(asked).toEqual(["lunch menu"]);
      expect(answer).toBe(['Your notes matching "lunch menu" (1):', "• Lunch place", "Menu: [Luigi's](https://example.com/menu)"].join("\n"));
    },
  );

  it("says it can't read notes when the Task wasn't given them", async () => {
    expect(await recall("recall notes: passport")).toBe("I can't read your notes here.");
  });
});

describe("the canned Assistant, asked for action items (spec #263)", () => {
  it("writes each as a <todo> line, with its due date when given", async () => {
    expect(await ask("action items: Reply to Dana due 2026-12-21 | Pay the electricity bill")).toBe(
      'Here are your action items.\n<todo due="2026-12-21">Reply to Dana</todo>\n<todo>Pay the electricity bill</todo>',
    );
  });
});

describe("the canned Assistant, asked to draft a Skill (spec #264)", () => {
  const prompt = (name?: string) =>
    [
      "Draft an Assistant Skill (a SKILL.md) from the request and the answer below, so the same request can be answered the same way again.",
      "Write the whole file inside one <skill> block.",
      ...(name === undefined ? [] : [`Name it exactly: ${name}`]),
      'Request: "Check TLV–BKK fares\\nfor June, please!"',
      'Answer: "Cheapest: $612."',
    ].join("\n");

  it("writes one <skill> block, named from the request", async () => {
    expect(await ask(prompt())).toBe(
      [
        "A Skill drafted by the canned Assistant.",
        "<skill>",
        "---",
        "name: check-tlv-bkk-fares-for-june",
        'description: Answers "Check TLV–BKK fares for June, please!" the way an earlier answer did.',
        "---",
        "# check-tlv-bkk-fares-for-june",
        "",
        "When the owner asks: Check TLV–BKK fares for June, please!",
        "Answer the way the earlier answer did, with what is true now.",
        "</skill>",
      ].join("\n"),
    );
  });

  it("uses the name the owner gave", async () => {
    expect(await ask(prompt("fare-watch"))).toContain("name: fare-watch\n");
  });
});
