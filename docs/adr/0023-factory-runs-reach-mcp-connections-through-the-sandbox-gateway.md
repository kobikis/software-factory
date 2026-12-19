# Factory Runs reach MCP connections through the sandbox gateway, per agent role, each tool Off, Ask or On

Replaces ADR-0017, which gave MCP connections to the Assistant only; the Assistant moved to kobikis/qbot (spec #275). Builds on ADR-0007 and ADR-0012.

The owner links remote MCP servers to the factory from **Factory settings → MCP connections** (UI only, since choosing tools needs the server's live tool list). Runs then reach them as Claude Code MCP servers, next to the Brain's.

**Who gets one.** Each connection lists the agent roles that may use it: PM, Onboarding, each Implementer (backend, frontend, data, devops), each Reviewer (`<role> review`), and each Lens (security, privacy, doubt, docs). These are the names Runs already carry. It also lists the Target Repos it serves. Both lists start empty, so a new connection reaches no Run. A Run gets a connection when its role is ticked and its Ticket's Target Repo is listed; a PM or Onboarding Run uses its Order's Target Repos. The **Verifier never gets one** and can't be ticked: it holds the Holdout Scenarios (ADR-0006). The **grilling PM**, which writes them, gets PM's connections, but every one of its calls works as Ask, so nothing leaves it without the owner seeing the arguments. The spec and to-tickets PM Runs never see the scenarios and use the switches as set. The Supervisor runs with no tools and isn't listed. Pretend and canned agents get none.

**Each tool is Off, Ask or On, per agent role, and starts Off.** Runs work while the owner is away, so nothing is On until the owner turns it On. The switches can differ per agent role, and start identical. Each tool is pinned (name, description, input schema) as the owner last reviewed it: a changed tool stops working until reviewed again, and a tool the server adds arrives Off. Tools aren't marked read or write; a server's own hints can't be trusted.

**Through the sandbox gateway only.** The gateway serves each connection at `/mcp/<name>` and is the only MCP client. The Run's `--mcp-config` points Claude Code there with the Run's turn key. The gateway holds the credential (none, a header token, or an OAuth token the factory brokers; all in the Keychain). It answers `tools/list` with only what this turn's Run may use, and refuses `tools/call` of anything else. It decides on every call, so turning a tool Off or removing a role or connection takes effect at once. It connects to servers over HTTPS to public addresses only, checked after DNS and with no redirects. The egress allowlist is unchanged: sandboxes reach no new host. A sandbox never holds an MCP credential, and no credential is written to a log, an event, the Brain or the tracker.

**Ask waits as a Question does.** An HTTP call can't stay open for hours, so the gateway answers an Ask call at once ("this call waits for the owner's approval: end your turn") and the factory opens an Inbox item with the connection, the tool and the exact arguments. Approve makes the call once, by the factory through the gateway's client, and resumes the same Run session with the result; Reject resumes it with the owner's note. The Run counts as waiting on the owner, not stalled, and doesn't count toward the Runs working at once.

**What we accepted.**
- A result is untrusted content in an agent's context, and could steer an Implementer. Code still passes Reviewers, Lenses and the merge Gate, and Reviewers and Lenses are given the Implementer's MCP calls (tool and shortened arguments) to judge it.
- Any On or Ask tool can receive what the Run has read, including the repo's code. Every Run reads private code, so ADR-0017's close-after-a-private-read rule would close everything; each card warns of it instead, and the owner chooses each tool and role.
- A connection's sign-in expiring, or its server failing, shows the agent an error and the Run carries on; the card needs attention and the Order's conversation says so once per connection.

## Considered Options

- **Every Run, every repo**: simplest, but a Sentry project's server would reach unrelated repos, and the Verifier would hold the scenarios beside an outbound tool.
- **A credential in the sandbox**: breaks ADR-0007.
- **The grilling PM gets none**: strict, but grilling goes better with the context a lookup gives, and the owner is in that conversation anyway.
- **On or Off only**: a tracker's "create issue" would have to run unseen or not at all.
- **Adding MCP hosts to the egress allowlist**: sandboxes would reach the server directly, and with it whatever else it serves.
