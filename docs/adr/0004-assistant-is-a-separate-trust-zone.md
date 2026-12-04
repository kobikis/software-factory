# The Assistant is a separate trust zone from the factory

The Assistant runs as its own process with its own credentials and read-only connectors. It has no shell and no Target Repo access, and anything it would send out needs the human's approval. Its memory lives in a private store outside the Brain that factory agents can never read. Factory agents in turn get no access to personal data.

An agent that combines private data, untrusted content (such as email) and a way to send data out is the "lethal trifecta" (Simon Willison) that has repeatedly compromised OpenClaw-style assistants. Long-lived memory makes it worse, because an injected instruction can lie dormant for weeks. Splitting the zones means no single agent holds all three. The only thing shared is the human-edited working-preferences file in the Brain.

The Assistant can only *suggest* an Order, as an Inbox item. Nothing becomes an Order until the human approves or rewrites the text, so content the Assistant read (an email, for example) never reaches the factory automatically.
