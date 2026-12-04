# Slack and the factory UI are equal Surfaces over one Foreman command API

Every action on one Surface is available on the other: starting an Order, answering grilling questions, approving a Gate, answering an agent's question, running an Assistant Task, checking status. To make that hold, the Foreman owns every conversation and all state. Slack and the UI are thin clients that send the same commands and render the same events, with no business logic in either.

This rules out Anthropic's Claude Tag as the Slack front door: it owns its own conversations and pipeline, needs a Team or Enterprise plan, and the UI couldn't share its state.

## Amendment: what stays UI-only

The owner's stated requirement is "everything I can do from Slack I can do in the UI", not the reverse. So Slack covers the work an Order needs (starting it, answering, deciding Inbox items, `cap $<n>` and `abandon` in its thread, `status`, `ask`), and `settings` only shows the current Settings with a link to the UI. Editing Settings, the Brain browser and Brain search are UI-only: they are dense forms and long pages that read badly as chat, and nothing in an Order waits on them.
