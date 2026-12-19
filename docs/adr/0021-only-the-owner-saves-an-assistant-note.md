# Only the owner saves an Assistant note, so a note counts as the owner's words

Status: Superseded (2026-12-19): the Assistant moved to kobikis/qbot.

An Assistant note is made only by the owner: on the Assistant page's Notes tab, or by a Slack or Telegram message that starts with `note`, which the factory saves without running the Assistant. The Assistant gets a tool to recall notes and nothing to write one. This lets a recalled note count as the owner's own words, so recalling one doesn't mark a Task external the way a recalled email does. A page fetched from a note's link is still external.

## Considered Options

- **The Assistant saves notes when it judges the owner wants one** ("keep this for later"). It reads like natural chat, but the Assistant would gain its first write of its own (ADR-0004 keeps it read-only, and ADR-0015 lets it only propose). A prompt injection in mail or a web page could then plant a note that later Tasks trust as the owner's. Rejected.
- **Treat notes as external content.** This is safe whoever wrote the note, but every Task that recalls one, such as "my passport number", would be marked external and limited for the rest of it. That punishes the owner's own words. Rejected, since only the owner can write a note.

## Consequences

Files attached to an ordinary chat message (not a `note`) are used in that Task only and then deleted, and memory keeps only their names. Anything worth keeping goes into a note, so there is one place files are kept and one set of rules for them.

## Amendment (spec #273): the Assistant adds to the owner's lists

A list is an Assistant note with items. The owner makes a list and changes it, but the Assistant may now add items to one, or make one, with `<list>` lines in its answer: its first write to a note, done by the factory. So an item it added no longer counts as the owner's words: it carries `by: "assistant"`, and a Task whose `note_recall` finds a list holding one is marked as having read external content. The rest of a list, and every other note, stays the owner's words, and an item becomes the owner's when they edit it. The Assistant still can't tick, remove or delete anything, nor change a value without the owner's Yes.
