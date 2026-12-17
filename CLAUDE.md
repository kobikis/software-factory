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
