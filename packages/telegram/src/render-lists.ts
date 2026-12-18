import { isPlainItem, LIST_DELETE_BUTTONS, listCounts, listInOrder, listItemLine, type AssistantList, type ListReply } from "@software-factory/foreman";
import type { TelegramKeyboard } from "./bot-api.ts";
import { characters, ellipsized, lineRoom } from "./fit.ts";

// What the Telegram bot says about the owner's lists (spec #273). Plain text,
// like everything the bot sends: an item may come from mail through the
// Assistant, and nothing in it is read as a link or formatting.

/** How many plain items get a tick button, within Telegram's 100 buttons a message. */
const TICK_BUTTONS = 50;

/** The `callback_data` of an item's tick button, within Telegram's 64 bytes: a list id is a UUID, an item id 8 characters. */
export const listTickData = (listId: string, itemId: string) => `lt:${listId}:${itemId}`;
/** The `callback_data` of Delete or Keep under `list delete`. */
export const listDeleteData = (remove: boolean, listId: string) => `ld:${remove ? "y" : "n"}:${listId}`;

/** A list button's list and item, or delete decision, if its data is one of the bot's. */
export function parseListData(data: string | undefined): { readonly listId: string; readonly itemId: string } | { readonly listId: string; readonly remove: boolean } | undefined {
  const tick = /^lt:([\w-]{1,40}):([\w-]{1,20})$/.exec(data ?? "");
  if (tick !== null) return { listId: tick[1]!, itemId: tick[2]! };
  const remove = /^ld:([yn]):([\w-]{1,40})$/.exec(data ?? "");
  return remove === null ? undefined : { listId: remove[2]!, remove: remove[1] === "y" };
}

/**
 * A list: its name and counts, its entries as `key: value` lines, then its
 * open items and its ticked ones, with a tick button for each of the first
 * 50 plain items. Each line is shortened as needed so the whole list fits
 * one message.
 */
export function renderList(list: AssistantList): { text: string; keyboard?: TelegramKeyboard } {
  const heading = `${list.title} (${listCounts(list)})`;
  const items = listInOrder(list);
  const room = lineRoom(items.length, characters(heading) + 1);
  const ticks = items.filter(isPlainItem).slice(0, TICK_BUTTONS);
  return {
    text: [heading, ...items.map((item) => ellipsized(listItemLine(item), room))].join("\n"),
    ...(ticks.length > 0 && { keyboard: { inline_keyboard: ticks.map((item) => [{ text: ellipsized(listItemLine(item), 60), callback_data: listTickData(list.id, item.id) }]) } }),
  };
}

/** A list command's reply: a list with its tick buttons, a delete with Delete and Keep, or words. */
export function renderListReply(reply: ListReply): { text: string; keyboard?: TelegramKeyboard } {
  if (reply.list !== undefined) return renderList(reply.list);
  if (reply.confirmDelete !== undefined) {
    const { listId } = reply.confirmDelete;
    return {
      text: reply.text,
      keyboard: { inline_keyboard: [[{ text: LIST_DELETE_BUTTONS.yes, callback_data: listDeleteData(true, listId) }, { text: LIST_DELETE_BUTTONS.no, callback_data: listDeleteData(false, listId) }]] },
    };
  }
  return { text: reply.text };
}
