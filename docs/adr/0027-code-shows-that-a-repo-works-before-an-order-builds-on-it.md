# Code shows that a repo still works before an Order builds on it, and only Building waits

Builds on ADR-0007, ADR-0014 and ADR-0018 (spec #290). Onboarding proves once that a Target Repo works. A test command renamed later, a broken main branch or a Boot step that stopped working came to light only when agents were already building: the Implementer fought a problem that wasn't in its Ticket, and its attempts and money went with it. So every Target Repo of every Order now gets a **Readiness check**.

**What it proves.** What the Order's agents will need, on the repo's default branch:

- the Run Recipe can be read, and the image that the repo's Runs use is there;
- the Test command passes on the default branch's latest commit, in that image;
- the app boots, is seeded and passes its health check, as a Companion repo's app is started.

The tests and the app run one after the other, in throwaway sandboxes on throwaway branches. A repo with no Test section, or with no app to boot, skips that part, and the conversation says so.

**Code, not an agent.** Whether a command exits with 0 and whether a health check passes are facts, and code reads a fact for nothing, the same way each time (ADR-0014). So the check costs no tokens, and neither Coding Hours, a pause nor a cost cap holds it. What an agent could add is a repair, and that is work on the owner's repo that nobody ordered. The factory says what broke; the owner fixes it, or orders the fix.

**Only Building waits.** The check starts when the Order goes on to grilling and runs beside it. Tests and a boot can take many minutes, and nothing in the grilling, the spec or the Tickets depends on them. In most Orders the check is over before the owner has answered. Building is the first phase that spends real money on the repo as it is, so that is where the Order stops: its Tickets stay Ready, and no Implementer Run starts until every Target Repo has passed. One place asks whether the Order may build, and nothing else about a Ticket changes.

**The repo is blamed only for its own failures.** Tests or an app that fail are tried once more before the owner hears of it, so one flaky test doesn't stop an Order. Only the part that failed runs again while the commit and the image are the same: they are what a proof is about, so tests that passed on them needn't pass twice because the app didn't come up. A sandbox that didn't start, a gateway that is down, a branch that couldn't be fetched or dev secrets that couldn't be read say nothing about the repo: the check is tried again after a pause, and if it keeps failing the item says that the repo *couldn't be checked*. An image that is still building is waited for, and a failed one already has an item of its own.

**The owner may go on anyway.** A failed check opens one Inbox item per repo, with **Check again** and **Go on anyway**. A hard stop would be wrong, because the Order may be the one that fixes the tests, and because the owner may know that a failure doesn't matter to it. The choice is the owner's alone, on either Surface (ADR-0005), and no agent can ask for it. It covers that repo in that Order only: the next Order is checked again, so one exception never becomes the rule.

**What a pass is remembered by.** The default branch's commit and the image, per Target Repo. Together they fix everything the check ran: the code, the Run Recipe (it is read from the default branch) and the tools. A second Order on the same pair runs nothing, and its conversation says what was proved and when. The two parts are remembered apart, so tests that passed before an app that didn't come up aren't run again. A new commit or a rebuilt image is a new pair and is checked. A pass has no age limit, because time alone changes neither of the two. A failure is never remembered: its cause may be outside the pair, and checking again is how the owner finds out that it is gone. Go on anyway isn't a pass, so it isn't remembered as one either.

Passes belong to the factory, not to the Order whose check ran, so they outlive it. Only the latest pair per repo is kept, since default branches move forward and an older pair rarely comes back.

**Onboarding's proof counts only for the same pair.** Onboarding runs the tests on its own branch, before its pull request merges. GitHub's merge makes a new commit, and an image built for the proof is thrown away after it, so in both cases the pair is a new one and the tests run again. What is left is a Local repo on the Base image whose owner's merge was a fast-forward. We could have compared the files instead of the commit, which would cover most merges. We kept one plain rule: what is proven is what the default branch is, to the commit. The price is one more test run per onboarded repo, in the background, once.

**Dev secrets only (ADR-0007).** The tests get no credentials, as in a Local repo's `local tests` Check. The app gets the repo's dev secrets, as a Companion does. What the item shows of the output has those values and anything shaped like a credential removed, since it goes to Slack too. A secret with no dev value in the store doesn't stop the check: the app is started without it, as a Run would be, and if it doesn't come up the item names that secret.

**A restart runs it again; abandoning doesn't stop it midway.** How each repo stands is kept in the checkpoint, with each part that passed, but not how far a sandbox at work had got: the part it was on runs again from the start after a restart. Running a part twice costs minutes and no money, which is less than keeping track of a half-done sandbox, and it lets the factory restart without waiting for a check. An abandoned Order's queued checks are dropped. The one at work ends by itself, within the Run Recipe's time limits. Its Order hears nothing of it, but a pass is still a pass, so the repo's other Orders use it.

**One sandbox at a time.** The checks of the whole factory take turns. They share the owner's Mac with the Runs, and a check that starts a little later rarely delays anything, since only Building waits for it.

## Considered Options

- **Wait before the grilling:** the owner would hear of a broken repo before answering anything, but every Order would start with minutes of nothing, also when all is well, which is nearly always.
- **Let an agent look the repo over, and score it:** it costs tokens on every Order, and a score isn't proof. The owner would still have to decide what a 7 means.
- **Let an agent repair what fails:** see above. An Order can do it, with a spec and the usual Gates.
- **Check on a schedule:** it would spend the Mac's time on repos with no Order, and the last pass could still be older than the last commit.
- **Remember a pass for a day:** simpler, but a commit pushed an hour later could break everything, and an unchanged repo would be checked again for no reason.
- **Rely on the Finish check:** it runs the same tests, but after an Implementer has worked, and it can't tell a test the Ticket broke from one that was already failing.

## Consequences

- Two things that the app or the tests depend on aren't in the pair: a dev secret that was changed or removed, and an image rebuilt under the same `FACTORY_SANDBOX_IMAGE` name. A remembered pass doesn't notice either.
- An Order can reach Building sooner than a slow check ends. The Order's page, the Orders list and Slack's `status?` say what Building waits for.
- A Ticket whose finish check fails can no longer blame the repo, unless the owner went on anyway or somebody pushed a broken commit since: the check proves the default branch as it was, not as it will be.
- The check reads only what the Run Recipe names. End-to-end tests that its Test section leaves out aren't run, and a Companion repo that isn't a Target Repo of the Order isn't checked.
- Orders that were past grilling when the factory learned to check carry on without one.
