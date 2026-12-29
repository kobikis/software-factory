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

## Lesson: Typecheck through npm after `npm ci`

In a fresh sandbox worktree there is no `node_modules`, so a bare `tsc` exits 127. The Implementer and Reviewer of #350 both left the typecheck unconfirmed because of this. Run `export PATH="/opt/node26/bin:$PATH"; npm ci && npm run typecheck`, as the Run Recipe's Test section does.
