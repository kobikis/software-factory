# The pipeline stays in code, and is described in the Open Factory Spec, not read from it

Warp's [Open Factory Spec](https://www.warp.dev/open-source/open-factory-spec) (v0.1) is a file format. A factory is a folder of version-controlled files:
- a `factory.yaml`;
- workers, which are agents, one of them the foreman;
- a blueprint: a graph of stages, with conditional edges and human gates;
- automations with triggers;
- runners, webhooks, skills, scorers and benchmarks.

Any runtime that reads that folder runs the factory it describes. This factory is the other way round. Its pipeline (Intake, Onboarding, Grilling, Spec Gate, Ticketing, Building, Verifying, Merge Gate, Retro) is code in the Foreman. The Foreman is ordinary TypeScript, not an agent ([ADR-0008](0008-foreman-runs-inside-the-ui-server-process.md)). Its brakes run before any agent reviews ([ADR-0014](0014-deterministic-brakes-run-before-agent-review.md)). [docs/open-factory-spec.md](../open-factory-spec.md) compares the two area by area.

**The pipeline stays in code.** The Foreman keeps deciding, in code, what runs next:
- the order of the stages;
- the two Gates;
- when a Ticket is blocked;
- when it gets another attempt, and when it stops early.

The factory doesn't read a blueprint, workers, gates or triggers from files. Its guarantees hold because no file can change them:
- A Ticket can't loosen its own checks: the Run Recipe and `.sandcastle/Dockerfile` are read from the default branch only.
- Nothing reaches main without the merge Gate.
- Only the Foreman starts a Run.
- Holdout Scenarios stay out of every builder's sight.
- Every Run is bounded by the cost limits.

A blueprint that could drop the merge Gate, reorder Verifying before Building, or let an agent start agents would have to be checked against each of those. The Foreman would then become an interpreter of someone else's graph, and its tests would have to cover every graph a file could declare.

What a repo or the owner may change stays what it is today:
- Settings: models per Role, limits, Coding Hours, Skills;
- the Run Recipe: Test, Warm, Diff check, required secrets;
- the repo's own `.sandcastle/Dockerfile`;
- Brain lessons, which the owner approves.

**The spec is the vocabulary we describe the factory in.** The factory will write a read-only export of itself as an Open Factory tree:
- `factory.yaml` with its Target Repos;
- one worker per Role, with its model and skills;
- the foreman;
- the blueprint, with its stages and its two gates;
- a runner per Target Repo image;
- the network policy from the sandbox allowlist;
- secrets by name.

The export describes; changing it changes nothing. Things the spec has no field for (cost limits, the Diff check, Holdout Scenarios, conflict passes) go under an `x-software-factory` key, the spec's own extension point. Its purpose is to say what this factory is in a shared vocabulary that people and other tools can read and compare. It isn't a step toward the factory reading the format back.

## Considered Options

- **Adopt the spec as configuration:** the factory reads its pipeline, workers, gates and triggers from an Open Factory tree, a conforming runtime. This is the largest change. Every guarantee above would become a check on a declared graph, the spec's foreman worker is an agent where ours is code, and the spec has no place for cost limits, the deterministic brakes or Holdout Scenarios. Rejected for now. Revisit if the owner wants several differently shaped pipelines, or if other runtimes for the format become worth interoperating with.
- **Keep the pipeline in code, with no tie to the spec:** the least work, and the comparison doc would be the only link. Rejected because the export is cheap and makes the factory legible to readers who know the spec.
- **Let a file adjust a fixed pipeline** (skip Grilling, add a gate, add an event trigger): a middle way. Rejected as a general mechanism: each switch is a guarantee to re-prove. Single changes (an event trigger that starts an Order, say) can still come as features of their own, each with its own spec.

## Consequences

- The factory doesn't conform to the Open Factory Spec and won't claim to. The README and the comparison doc say so.
- The export is #194. It must hold no secret values, only names, like the spec. It must leave Holdout Scenarios out.
- When the spec gains a version, the export follows it. The comparison doc is refreshed then too.
