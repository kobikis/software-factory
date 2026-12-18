import { SKILL_OFFER_BUTTONS, skillOfferLine, type AssistantSkillItem, type AssistantTaskView, type SkillOfferView } from "@software-factory/foreman";
import { MAX_MESSAGE_LENGTH, type TelegramKeyboard } from "./bot-api.ts";

/** A Skill offer's button data (spec #266, #264): `skill:yes|no:<taskId>`, within Telegram's 64 bytes for a Task id that is a UUID. */
export function skillOfferData(accept: boolean, taskId: string): string {
  return `skill:${accept ? "yes" : "no"}:${taskId}`;
}

/** A press's data read back; undefined for anything else. */
export function parseSkillOfferData(data: string | undefined): { readonly taskId: string; readonly accept: boolean } | undefined {
  const match = /^skill:(yes|no):([\w-]{1,50})$/.exec(data ?? "");
  return match === null ? undefined : { accept: match[1] === "yes", taskId: match[2]! };
}

/** A Task's Skill offer, as its own message under the answer: plain text, as every Telegram message is. */
export function renderSkillOffer(offer: SkillOfferView): string {
  return skillOfferLine(offer);
}

/** Its two buttons while it waits: Draft it / No, or Switch / Keep it. */
export function skillOfferKeyboard(task: AssistantTaskView, offer: SkillOfferView): TelegramKeyboard {
  const labels = SKILL_OFFER_BUTTONS[offer.kind];
  return {
    inline_keyboard: [
      [
        { text: labels.yes, callback_data: skillOfferData(true, task.id) },
        { text: labels.no, callback_data: skillOfferData(false, task.id) },
      ],
    ],
  };
}

/** What `save as skill` says where it finds no answer to save. */
export const NO_ANSWER_TO_SAVE =
  'There\'s no answer of the Assistant\'s here to save as a Skill. Reply "save as skill" (or "save as skill <name>") to the answer you want to save.';

/** Why `save as skill` couldn't start a draft. */
export function renderSaveAsSkillRefusal(error: string): string {
  return `Couldn't save that as a Skill: ${error}`;
}

/** A Proposed Assistant Skill above its buttons: what it is, and the whole SKILL.md as plain text. */
function wholeSkill(item: AssistantSkillItem): string {
  return [item.title, item.description, "The whole SKILL.md, as it would be saved. Nothing reaches Assistant skills unless you approve:", "", item.skill.trimEnd()].join("\n");
}

/** Whether the whole draft fits one message, so the owner can read all of it before the buttons. */
export function skillFitsTelegram(item: AssistantSkillItem): boolean {
  return [...wholeSkill(item)].length <= MAX_MESSAGE_LENGTH;
}

/** The Proposed Assistant Skill as one message: whole when it fits, otherwise where to read and decide it. */
export function renderProposedSkill(item: AssistantSkillItem): string {
  if (skillFitsTelegram(item)) return wholeSkill(item);
  return [
    item.title,
    item.description,
    `The draft is too long to show here whole (${[...item.skill].length} characters): read it and approve or reject it in the factory's Inbox.`,
  ].join("\n");
}
