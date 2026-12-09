# Slack and the factory UI are equal Surfaces over one Foreman command API

Every action on one Surface is available on the other: starting an Order, answering grilling questions, approving a Gate, answering an agent's question, running an Assistant Task, checking status. To make that hold, the Foreman owns every conversation and all state. Slack and the UI are thin clients that send the same commands and render the same events, with no business logic in either.

This rules out Anthropic's Claude Tag as the Slack front door: it owns its own conversations and pipeline, needs a Team or Enterprise plan, and the UI couldn't share its state.

## Amendment: Surfaces accept the owner only

A Surface is the owner's, not its channel's. In a shared Slack workspace anyone in a channel the bot is in can mention it, so a chat Surface takes Assistant requests and factory changes from the owner's own user id only (`SLACK_OWNER_USER_ID` or the Slack card), and from no one while none is set; it never falls back to open. Anyone else gets a neutral reply and nothing runs, and the owner is told through an UnknownSender Inbox item. Read-only status and settings stay open in the factory channel. This is the one rule a chat Surface holds itself, because only the Surface knows who sent a message.

## Amendment: what stays UI-only

The owner's stated requirement is "everything I can do from Slack I can do in the UI", not the reverse. So Slack covers the work an Order needs (starting it, answering, deciding Inbox items, `cap $<n>` and `abandon` in its thread, `status`, `ask`), and `settings` only shows the current Settings with a link to the UI. Editing Settings, the Brain browser, Brain search and aiming a lesson (editing a proposed lesson's audience and areas before approving it; Slack approves it with the tags the Retro proposed) are UI-only: they are dense forms and long pages that read badly as chat, and nothing in an Order waits on them. So are the Assistant's privacy controls (Forget, Forget everything, Pause memory, and Clear log for what the Assistant read) and Telegram pairing: each is a deliberate, sometimes irreversible step behind a confirmation the owner takes at the factory UI, and Slack only lists memory and activity, by DM.

## Amendment: Telegram is an Assistant-only Surface

Telegram reaches the owner's phone without opening the factory to the internet (long polling, never a webhook), but its bot chats aren't end-to-end encrypted and a phone is easy to lose, so it isn't an equal Surface: it asks the Assistant and decides what the Assistant proposes (its actions and Order suggestions, with inline buttons), and hears the Assistant's answers, digest and urgent news. The factory's Orders, Gates, caps and Settings stay in the UI and Slack, and the Foreman refuses any other command from Telegram, so a Surface bug can't widen that. The owner-only rule above applies: the owner pairs once with a one-time code from the Telegram card, anyone else and any group is refused and reported, and with no owner paired the bot takes requests from no one.

Amendment (schedules on Telegram): a schedule of Assistant Tasks is the Assistant's, so Telegram makes, lists, pauses, resumes and deletes the owner's schedules, and decides their Inbox items, like Slack; each typed one still waits for approval. The Schedules form stays in the UI, and Orders, Gates, caps and Settings stay off Telegram.

Amendment (spec #128, `skills` in Slack and Telegram): one piece of Settings reaches both chat Surfaces, read-only. `skills` lists the Skill Library (each Skill with its version, who it is for and whether it is enabled, and the Built-in skills) with a link to Settings → Skills, so the owner can check from their phone what a Run or Task would get (story 29). No command in Slack or Telegram changes the library: `skills add`, `remove` and the like get a reply pointing to the UI. The Surfaces are handed the library list-only, so a Surface bug can't change it either. Adding, aiming, switching, updating and removing Skills stay UI-only, as editing Settings does.
