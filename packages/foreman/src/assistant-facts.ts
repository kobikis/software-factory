/**
 * The owner's facts and standing instructions (spec #266, #260): a short list
 * only they write, kept in the Assistant's zone and sent with every Task. The
 * Assistant may propose one with a `<remember>` block in its answer; the
 * factory takes the blocks out, checks them, and shows each as a proposal
 * with Remember and No buttons. Nothing is saved without the owner's tap.
 */

import type { ListValueProposal } from "./assistant-lists.ts";

/** The most facts the owner can keep. Twin of the zone's FACTS_MAX (protocol.ts). */
export const FACTS_MAX = 50;
/** The longest a fact can be, in characters. Twin of the zone's FACT_MAX_LENGTH. */
export const FACT_MAX_LENGTH = 300;
/** The most `<remember>` proposals one answer may carry; more are dropped. */
export const REMEMBER_PROPOSALS_MAX = 2;

/** Said wherever the owner adds facts: what a fact reaches, and where secrets go instead. */
export const FACTS_PRIVACY_NOTE =
  "Facts go with every question and can end up in web searches and MCP calls, so don't put secrets or sensitive details there; keep those in Notes.";

/**
 * A fact the Assistant proposed under an answer, or a value on one of the
 * owner's lists it would change (spec #273), and what the owner made of it.
 */
export interface RememberProposalView {
  /** `r1`, `r2`: its place among the Task's proposed facts; `v1`, `v2` among its value changes. */
  readonly id: string;
  /** The fact as the model wrote it (untrusted), or an entry's new `key: value`: shown as text only, never Markdown. */
  readonly text: string;
  /** Remembered: the owner said yes (the fact kept, or the value changed); Declined: no. */
  readonly status: "Waiting" | "Remembered" | "Declined";
  /** Once Remembered: its number in the owner's facts. */
  readonly factNumber?: number;
  /** Set on a value change: the list, the key and its value now and as proposed. */
  readonly change?: ListValueProposal;
}

// In any case, as the zone leaves it out of memory (answer-blocks.ts).
const REMEMBER_BLOCK = /<remember>([\s\S]*?)<\/remember>/gi;

/** A fact's words as the zone keeps them: whitespace folded to single spaces, trimmed. */
export function factText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Takes every `<remember>…</remember>` block out of an answer. What the
 * model writes is untrusted: each block's text is folded to one line, and an
 * empty one, one over 300 characters or a repeat is dropped; only the first
 * two are kept. An unclosed tag stays in the answer as written.
 */
export function takeRememberProposals(answer: string): { readonly result: string; readonly proposals: readonly string[] } {
  const proposals: string[] = [];
  for (const [, inside] of answer.matchAll(REMEMBER_BLOCK)) {
    const text = factText(inside!);
    if (text === "" || [...text].length > FACT_MAX_LENGTH || proposals.includes(text)) continue;
    if (proposals.length < REMEMBER_PROPOSALS_MAX) proposals.push(text);
  }
  const result = answer.replace(REMEMBER_BLOCK, "");
  return { result: result === answer ? answer : result.trim(), proposals };
}

/** The Task's proposals, as the view keeps them: its facts, then the list values it would change; none when the answer had none. */
export function rememberProposalsOf(proposals: readonly string[], changes: readonly ListValueProposal[] = []): { readonly rememberProposals?: readonly RememberProposalView[] } {
  if (proposals.length === 0 && changes.length === 0) return {};
  return {
    rememberProposals: [
      ...proposals.map((text, index): RememberProposalView => ({ id: `r${index + 1}`, text, status: "Waiting" })),
      ...changes.map((change, index): RememberProposalView => ({ id: `v${index + 1}`, text: `${change.key}: ${change.to}`, status: "Waiting", change })),
    ],
  };
}

/** The words every Surface shows for a proposal: the question while it waits, then what the owner decided. */
export function rememberProposalLine(proposal: RememberProposalView): string {
  const { change } = proposal;
  if (change !== undefined) {
    if (proposal.status === "Remembered") return `Changed ${change.key} from ${change.from} to ${change.to} in ${change.list}.`;
    if (proposal.status === "Declined") return `Kept ${change.key} as ${change.from} in ${change.list}.`;
    return `Change ${change.key} from ${change.from} to ${change.to} in ${change.list}?`;
  }
  if (proposal.status === "Remembered") return `Remembered: ${proposal.text}${proposal.factNumber === undefined ? "" : ` (fact ${proposal.factNumber})`}`;
  if (proposal.status === "Declined") return `Not remembered: ${proposal.text}`;
  return `Remember this? ${proposal.text}`;
}

/** The two buttons' labels on a proposed fact, on every Surface. */
export const REMEMBER_BUTTONS = { yes: "Remember", no: "No" } as const;
/** The two buttons' labels on a proposed value change (spec #273). */
export const LIST_CHANGE_BUTTONS = { yes: "Yes", no: "No" } as const;

/** A proposal's two buttons' labels, on every Surface. */
export function rememberButtons(proposal: RememberProposalView): { readonly yes: string; readonly no: string } {
  return proposal.change === undefined ? REMEMBER_BUTTONS : LIST_CHANGE_BUTTONS;
}
