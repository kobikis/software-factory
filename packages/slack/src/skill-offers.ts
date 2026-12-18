import { SKILL_OFFER_BUTTONS, skillOfferLine, type AssistantTaskView, type SkillOfferView } from "@software-factory/foreman";
import type { SlackBlock } from "./slack-api.ts";

/** The action ids of a Skill offer's two buttons (spec #266, #264): Draft it / No, or Switch / Keep it. Each button's value is the Task's id. */
export const SKILL_OFFER_YES_ACTION = "skill_offer_yes";
export const SKILL_OFFER_NO_ACTION = "skill_offer_no";

/** Slack mrkdwn treats these three characters as control characters. */
const escape = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A button's value read back: the Task's id, or undefined for one the Surface didn't make. */
export function parseSkillOfferValue(value: string): string | undefined {
  return /^[\w-]{1,100}$/.test(value) ? value : undefined;
}

/**
 * A Task's Skill offer, as its own message under the answer: the question
 * with its two buttons while it waits, and what the owner chose after.
 */
export function renderSkillOffer(task: AssistantTaskView, offer: SkillOfferView): { text: string; blocks: SlackBlock[] } {
  const line = skillOfferLine(offer);
  const words: SlackBlock = { type: "section", text: { type: "plain_text", text: line, emoji: false } };
  if (offer.status !== "Waiting") return { text: escape(line), blocks: [words] };
  const labels = SKILL_OFFER_BUTTONS[offer.kind];
  const button = (action_id: string, text: string, style?: "primary") =>
    ({ type: "button", action_id, value: task.id, text: { type: "plain_text", text }, ...(style && { style }) }) as const;
  return {
    text: escape(line),
    blocks: [words, { type: "actions", block_id: `skill-offer:${offer.kind}`, elements: [button(SKILL_OFFER_YES_ACTION, labels.yes, "primary"), button(SKILL_OFFER_NO_ACTION, labels.no)] }],
  };
}

/** What `save as skill` says where it finds no answer to save. */
export const NO_ANSWER_TO_SAVE =
  "There's no answer of the Assistant's here to save as a Skill. Say `save as skill` (or `save as skill &lt;name&gt;`) in the thread of the answer you want to save.";

/** Why `save as skill` couldn't start a draft. */
export function renderSaveAsSkillRefusal(error: string): string {
  return `Couldn't save that as a Skill: ${escape(error)}`;
}
