# software-factory

## Agent skills

### Issue tracker

Issues and specs live in GitHub Issues (kobikis/software-factory), via the gh CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Default five roles: needs-triage, needs-info, ready-for-agent, ready-for-human, wontfix. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: root GLOSSARY.md + docs/adr/. See `docs/agents/domain.md`.

### Agent map and Run Recipe

Where the code, tests and docs live, the commands, and what not to touch: `docs/agents/agent-map.md`. How to boot, health-check and test the app in a factory sandbox: `docs/agents/run-recipe.md`.

## Lesson: In e2e tests, the 'What it looked up' link opens Activity for that one Task only

In software-factory's Assistant e2e tests, clicking a Task's "What it looked up" link opens Activity showing only that Task's lookups. To check the lookups of several Tasks, check each Task's Activity right after asking it, not all of them at the end. Found on Ticket #248 (Order b5b0e099).

## Lesson: The Assistant gateway's 8 MB Ollama body limit is below the 25 MB Attachment limit

In Order b5b0e099 (Ticket #233), the Ollama runtime started sending images as base64 in /api/chat's `images`. The Assistant gateway forwards at most 8 MB per request to Ollama (MAX_OLLAMA_BODY_BYTES in packages/assistant/src/gateway/gateway.ts), but an Attachment may be 25 MB (NOTE_ATTACHMENT_MAX_BYTES). A large image therefore fails a local Task with 'The local model refused the request'. Raise the limit for chat requests with images, or have the runtime fall back to the name and caption when the body would be too large.

## Lesson: File-backed stores in the Assistant zone must write-then-rename

In Order b5b0e099 (Ticket #232), the new Assistant note store rewrote its single `notes.json` in place with `writeFile`, though `zone/jsonl-store.ts` `rewrite` already writes `<file>.new` and renames it over the file. A crash or a full disk mid-write would leave every owner note unreadable. Any store that rewrites a whole file in `packages/assistant/src/zone` should reuse `jsonl-store` or write-then-rename, and Reviewers should check for it.
