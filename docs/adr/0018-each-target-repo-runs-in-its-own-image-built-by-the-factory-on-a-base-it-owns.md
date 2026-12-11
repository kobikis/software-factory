# Each Target Repo runs in its own image, built by the factory on a base it owns

Until now every Run, for every Target Repo, ran in one sandbox image: `software-factory-sandbox`, built by hand with `make image`, or whatever `FACTORY_SANDBOX_IMAGE` or the image field on Factory settings → Agents named. That image had Node and Debian's Python and nothing else a repo's tests might need, so a repo needing more failed at its finish check. The workaround (build a repo's image by hand, switch the one image setting) applied that repo's image to every repo and needed a restart. Onboarding's `.sandcastle/Dockerfile` copied about 200 lines of the factory's machinery into each repo, which went stale with every factory update, and nothing proved the image built or ran the repo's tests.

**The factory owns a Base image.** It holds all the factory's machinery (the finish-check hook, Claude Code's managed settings, the supply-chain guards, the hardening block, Claude Code and the skills plugin), built by the factory itself from its own definition, `packages/agent-runner-sandcastle/sandbox/Dockerfile`. Its tag is `software-factory-sandbox:<hash>`, the hash of that definition and the agent's uid and gid, so an unchanged definition reuses its image and a factory update builds a new one at the next start. Nobody runs `make image` any more.

**A repo adds only its toolchain.** Its `.sandcastle/Dockerfile`, read from the default branch only, so a Ticket can't change its own sandbox, starts `ARG FACTORY_BASE_IMAGE` / `FROM ${FACTORY_BASE_IMAGE}` and holds only the repo's own steps. That is its Repo image, tagged by a hash of the Dockerfile and the Base image's id, and built just before a Run needs one. A repo without the file runs on the Base image. A file still in the old full-template form is refused before any build.

**The factory adds its own last stage** to every Repo image: it strips setuid and setgid bits again, sets `USER agent`, and fails the build if the finish-check hook or the managed settings differ from the Base image's. A repo's Dockerfile can add tools, never weaken the sandbox.

**Every Run carries its image.** The Foreman picks the image just before each Run starts, and for the finish check and the `local tests` Check, and the runner passes it to the sandbox per Run. A working Run keeps the image it started in; a rebuild never changes a sandbox under a working agent. The gateway's relay runs on plain `node:22-bookworm`, so a new image never needs a restart. The image is no longer a Setting; `FACTORY_SANDBOX_IMAGE` stays as an escape hatch that makes every Run use one image, and the start-up log and Factory settings say so while it is set.

**Builds are the factory's, one at a time, with no secrets.** `docker build` with BuildKit, in a context folder holding only the Dockerfile, with an environment that holds none of the factory's secrets (no Claude credential, GitHub or Slack token, owner token). One build at a time; one past 20 minutes is stopped and failed. The last build log is kept under `FACTORY_DATA_DIR/sandbox-images/`.

**A failed build waits in the Inbox, and costs no attempt.** A failed or timed-out build opens a Sandbox image failed item with the last 60 lines of its log. For the Base image it offers Retry only, and every Run waits meanwhile. For a repo's image it offers Retry and Use the base image, which runs that repo on the Base image until its Dockerfile changes on the default branch; only that repo's Runs wait meanwhile. Runs that wait for an image never count as failed attempts.

## Considered Options

- **Keep one image, chosen in Settings**: what the factory had. It applies one repo's toolchain to every repo, needs a restart, and leaves the factory's machinery copied, and stale, in every repo.
- **Build the repo's whole Dockerfile as written**: simplest, but the machinery stays copied into each repo, and a repo could weaken the sandbox (drop the hardening, change the finish-check hook).
- **The owner builds images (`make image` per repo)**: no build code in the factory, but nothing rebuilds an image when a repo's Dockerfile or the factory changes, and a stale image runs silently.
- **Read the repo's Dockerfile from the Integration Branch**: a toolchain change could land with the code that needs it a step sooner, but a Ticket could change its own sandbox.

## Building it

Spec #159 builds this in steps. The first (#163) adds the `SandboxImages` port and its docker adapter, the Base image built at start with a queue, the 20-minute limit and the kept log, `RunRequest.image`, the fixed relay image, the retired image Setting, and the Base image's Sandbox image failed item, with Retry only. The second (#164) gives each Target Repo its Repo image: its `.sandcastle/Dockerfile` read from the default branch just before each of its Runs, built on the Base image through the same queue, tagged by the Dockerfile and the Base image's id, and its own Sandbox image failed item with Retry and Use the base image.
