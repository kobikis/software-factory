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

## Lesson: File-backed stores in the Assistant zone must write-then-rename

In Order b5b0e099 (Ticket #232), the new Assistant note store rewrote its single `notes.json` in place with `writeFile`, though `zone/jsonl-store.ts` `rewrite` already writes `<file>.new` and renames it over the file. A crash or a full disk mid-write would leave every owner note unreadable. Any store that rewrites a whole file in `packages/assistant/src/zone` should reuse `jsonl-store` or write-then-rename, and Reviewers should check for it.
