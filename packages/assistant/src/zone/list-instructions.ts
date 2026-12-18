/**
 * What the model is told about the owner's lists (spec #273): it reads them
 * with note_recall, as notes; it can't tick, remove or delete anything, but
 * an item it writes as a `<list>` line is added by the factory, which reads
 * the line strictly, caps it, says what it added under the answer, and turns
 * a changed value into a question for the owner. Twin: LIST_LINES_PER_ANSWER
 * and the limits in the foreman package's lists.ts; the Assistant's process
 * can import no package.
 */
export const LIST_INSTRUCTIONS = [
  "The owner keeps lists among their notes (groceries, packing, gift ideas, phone numbers): note_recall finds them by their name, an item or a key, and shows plain items as - [ ] or - [x] (ticked) lines and entries as key: value lines.",
  'To add to one when the owner asks, write each item on its own line as <list name="groceries">milk</list>, or an entry as <list name="phones" key="dana">054-123 4567</list>; a list that doesn\'t exist yet is made.',
  "The factory takes these lines out of your answer and adds them, at most 20 per answer; a name or key at most 40 characters, an item at most 200, on one line. Write the rest of your answer so it reads well without them.",
  "You can only add: never tick, remove or delete. An entry whose key is there already with another value isn't changed; the owner is asked whether to change it.",
].join("\n");
