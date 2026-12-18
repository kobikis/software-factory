import { isPlainItem, LIST_DELETE_BUTTONS, listItemLine, listInOrder, listLines, type AssistantList, type ListReply } from "@software-factory/foreman";
import { escapeMrkdwn } from "./render.ts";
import type { SlackBlock } from "./slack-api.ts";

// What Slack says about the owner's lists (spec #273). An item may come from
// mail through the Assistant, so the owner's words go in plain_text blocks,
// never read as links or formatting, and escaped in the message's text.

export const LIST_TICK_ACTION = "list_tick";
export const LIST_DELETE_YES_ACTION = "list_delete_yes";
export const LIST_DELETE_NO_ACTION = "list_delete_no";

/** How many plain items get a tick button: two actions blocks of Slack's 25 elements. */
const TICK_BUTTONS = 50;
/** Slack's limit on a section's text is 3000 characters; each section of the list stays under it. */
const SECTION_LENGTH = 2900;
/** Slack's limit on a button's text is 75 characters. */
const BUTTON_LENGTH = 75;

const cut = (text: string, max: number) => ([...text].length <= max ? text : `${[...text].slice(0, max - 1).join("")}…`);

/** A tick button's value: the list and the item. */
export function parseListTickValue(value: string): { readonly listId: string; readonly itemId: string } | undefined {
  const match = /^([\w-]{1,40}):([\w-]{1,20})$/.exec(value);
  return match === null ? undefined : { listId: match[1]!, itemId: match[2]! };
}

/** A list: its name and counts, entries, open items then ticked ones, in plain text, with a tick button for each of the first 50 plain items. */
export function renderList(list: AssistantList): { text: string; blocks: SlackBlock[] } {
  const sections: string[] = [];
  for (const line of listLines(list)) {
    const last = sections.at(-1);
    if (last !== undefined && last.length + line.length + 1 <= SECTION_LENGTH) sections[sections.length - 1] = `${last}\n${line}`;
    else sections.push(cut(line, SECTION_LENGTH));
  }
  const ticks = listInOrder(list).filter(isPlainItem).slice(0, TICK_BUTTONS);
  const rows: (typeof ticks)[] = [];
  for (let at = 0; at < ticks.length; at += 25) rows.push(ticks.slice(at, at + 25));
  return {
    text: listLines(list, escapeMrkdwn).join("\n"),
    blocks: [
      ...sections.map((text): SlackBlock => ({ type: "section", text: { type: "plain_text", text, emoji: false } })),
      ...rows.map(
        (row): SlackBlock => ({
          type: "actions",
          elements: row.map((item) => ({ type: "button", text: { type: "plain_text", text: cut(listItemLine(item), BUTTON_LENGTH), emoji: false }, action_id: LIST_TICK_ACTION, value: `${list.id}:${item.id}` })),
        }),
      ),
    ],
  };
}

/** A list command's reply: a list with its tick buttons, a delete with Delete and Keep, or words (escaped by the reply already). */
export function renderListReply(reply: ListReply): { text: string; blocks?: SlackBlock[] } {
  if (reply.list !== undefined) return renderList(reply.list);
  if (reply.confirmDelete === undefined) return { text: reply.text };
  const { listId } = reply.confirmDelete;
  const button = (actionId: string, label: string, style?: "danger") => ({ type: "button" as const, text: { type: "plain_text" as const, text: label }, action_id: actionId, value: listId, ...(style && { style }) });
  return {
    text: reply.text,
    blocks: [
      { type: "section", text: { type: "mrkdwn", text: reply.text } },
      { type: "actions", elements: [button(LIST_DELETE_YES_ACTION, LIST_DELETE_BUTTONS.yes, "danger"), button(LIST_DELETE_NO_ACTION, LIST_DELETE_BUTTONS.no)] },
    ],
  };
}
