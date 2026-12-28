# The Brain is a git repo of markdown; per-repo decisions stay in their Target Repo

All durable knowledge lives in a separate git repo of markdown (`factory-brain`): cross-repo decisions, Dossiers, per-repo summaries, working preferences and retro lessons. Agents can read it as plain files, git provides history and review for free, and it matches how Matt's skills already keep knowledge.

Three rules keep it a single source of truth:
- Decisions about one codebase stay in that Target Repo's `GLOSSARY.md` and `docs/adr/`, so they travel with the code. The Brain links to them and never copies them.
- Live Ticket state stays in GitHub Issues.
- Run events stay in a log that can be rebuilt. Any search index over the Brain is disposable.

Every Order's grilling transcript is written verbatim to its Dossier when the spec Gate is approved.

Agents never write to the Brain themselves. They propose changes, and only the Foreman commits. Dossier writes are mechanical and go in automatically. New decisions, preference changes and retro lessons wait in the Inbox for the human's approval. A closed Dossier never changes: a correction is a new decision that points back to the old one. The Brain's glossary holds only business vocabulary shared across Target Repos. The factory's own terms live in this repo's `GLOSSARY.md`.

Amendment (spec #84, aimed lessons): a lesson page carries its audience and areas (and a recurrence count) in front matter, the one piece of structured data on a Brain page, so the Foreman can pick each Run's lessons without an index; the page stays plain markdown below it, and repo lessons in a Target Repo's agent instructions stay untagged.

Amendment (spec #128, the Skill Library): the Brain is no longer markdown only. The Skill Library lives under `skills/`: each Skill's files at `skills/<name>/`, of any type (scripts and binary assets as well as markdown, each with its executable bit, which git keeps), and beside them a JSON manifest per Skill at `skills/<name>.json` saying its version, source, files, who it is for and whether it is enabled. Everywhere else the Brain stays markdown. Only the owner's actions in Settings → Skills write `skills/`, each one Brain commit made by the factory process. Agents can't: the Brain the Foreman commits agents' changes through refuses any path there, and there is no proposal kind for a Skill, so a Skill never waits in the Inbox like a lesson.

Amendment (ticket #138, two libraries): `skills/` now holds the Skill Library's two libraries, each in its own folder: `skills/factory/<name>/` and `skills/factory/<name>.json` for Factory skills (with the Built-in skills' switches), `skills/assistant/<name>/` and `skills/assistant/<name>.json` for Assistant skills. A Brain saved in the earlier layout is moved into them in one commit the first time the library is read; git keeps the old paths' history.

## Considered Options

- **A database (Postgres + vector search) as the system of record.** Rejected: agents need a tool layer to read it, there's no history or review without building it, and it is less friendly to humans.
- **An event log as the source of truth, with everything else generated from it.** Rejected: too much machinery for one user, and hard to read.

Amendment (spec #275, 2026-12-19, the Assistant moved to kobikis/qbot): the Skill Library is Factory skills alone, in `skills/factory/`. What the two-libraries amendment says of `skills/assistant/` no longer applies: the factory neither writes nor reads that folder, which stays in the Brain as the Assistant left it, and a library saved before #138's split is no longer split on its first read.

Amendment (spec #289, the Benchmark): the Benchmark's command commits its own results, under `benchmark/results/` only: see ADR-0025.

Amendment (ticket #346, retiring lessons): a lesson can leave the Brain. The Retro proposes to retire one that is fixed, repeated by another or contradicted; like every lesson change it waits in the Inbox, and once the owner approves, the Foreman deletes the page and its line in the lessons index in one commit. Git is the history: nothing is archived or marked. Outside the Skill Library, a lesson's page is the only thing the Foreman may delete: a store refuses a commit that would delete any other page, so decisions and Dossiers still never go away.
