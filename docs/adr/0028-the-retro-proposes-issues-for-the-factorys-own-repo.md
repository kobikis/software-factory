# The Retro proposes issues for the factory's own repo, and only the owner's approval posts one

Builds on ADR-0003 (ticket #348). Many lessons are about the factory's own code or prompts. No agent that reads one can act on it, so the problem comes back, the lesson's count goes up, and a Diff check rule, which can only be a forbidden pattern or a size limit, can't fix it either. So the Retro may propose an issue for the factory's own repo instead: the GitHub `origin` of the checkout the factory runs from, read from that checkout's git config at startup. A factory without one never asks for them.

An issue leaves the machine, and it goes to a repo that may be public, from an Order whose repo may be private. So:

- **Nothing is posted without the owner's approval.** The proposal waits in the Inbox as a Brain change item. The item names the repo, says that anyone may be able to read the issue, and shows the exact title and text. What is posted is what was shown: every safety step runs before the item opens, and an issue too long to show whole in Slack is refused rather than cut.
- **The Foreman makes the text safe, not the agent.** Quotes of Holdout Scenarios are withheld (if the scenarios can't be read, the issue is refused), text with something shaped like a credential is refused, and every `@` is followed by a zero-width space, so nobody is notified. The agent never names the repo. That the text describes only the factory's behaviour, with no code, names or details from the Target Repo, code can't check: the Retro is told so, and the owner reads it.
- **Only the Retro may propose one**, at most three per Order.
- **It starts no work.** The issue is labelled `needs-triage`, like any other nobody has looked at.

Opening an issue and writing the Brain can't be one step. The Foreman keeps the opened issue on the Inbox item before it does anything else, and before it opens one it looks for an issue with the same title and text, so approving again after a failure never opens a second one.

An issue that names a lesson marks it (`issue: <url>` in its front matter). A marked lesson is no longer due a Diff check rule and gives its place in a Run's prompt to the others, but stays in the Brain until the owner retires it: the issue isn't fixed yet.

## Considered Options

- **Start an Order on the factory's repo.** Rejected: the owner decides what is worth building, and an issue is where that is decided.
- **An Inbox item kind of its own.** Rejected: it is proposed, shown, approved, rejected and counted exactly like the Retro's other proposals, one of which (a lesson for a Target Repo) already lands outside the Brain.
