# Slack and the factory UI are equal Surfaces over one Foreman command API

Every action on one Surface is available on the other: starting an Order, answering grilling questions, approving a Gate, answering an agent's question, running an Assistant Task, checking status. To make that hold, the Foreman owns every conversation and all state. Slack and the UI are thin clients that send the same commands and render the same events, with no business logic in either.

This rules out Anthropic's Claude Tag as the Slack front door: it owns its own conversations and pipeline, needs a Team or Enterprise plan, and the UI couldn't share its state.
