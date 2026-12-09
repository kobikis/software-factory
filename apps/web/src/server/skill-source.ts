import type { SkillFetch, SkillSource } from "@software-factory/foreman";
import { FakeSkillSource } from "@software-factory/foreman/fakes";
import { GitHubSkillSource } from "@software-factory/tracker-github";
import { fakeSkillSourceOn } from "./fake-skill-source-flag";

/**
 * Where Add skill (Factory settings, Assistant settings) fetches a Skill from by its GitHub link: GitHub
 * through the factory's own gh (its existing access, so private repos work),
 * or with FACTORY_FAKE_SKILL_SOURCE=1 a made-up GitHub for the end-to-end
 * tests, which nothing contacts GitHub through.
 */
export function skillSourceFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): SkillSource {
  return fakeSkillSourceOn(env) ? new DemoSkillSource() : new GitHubSkillSource();
}

/** The made-up GitHub's folder links that hold a Skill of their own name: …/tree/main/<name>. */
const DEMO_FOLDER = /^https:\/\/github\.com\/e2e\/skills\/tree\/main\/([a-z0-9-]+)\/?$/;

/**
 * The end-to-end tests' GitHub. `e2e/skills/tree/main/<name>` holds an
 * instructions-only Skill called <name> (with scripts when the name has
 * "scripted" in it), so each test can add a Skill of its own. One with
 * "evolving" in its name gets a new commit each time its newest is asked for
 * again, so Check for update finds one. A SKILL.md
 * naming `tdd` is at `…/my-tdd`, two Skills are at the repo's top, and
 * `e2e/notes` has none.
 */
class DemoSkillSource implements SkillSource {
  readonly #fake = new FakeSkillSource();

  constructor() {
    this.#fake.publish("https://github.com/e2e/skills/tree/main/my-tdd", { "SKILL.md": skill("tdd", "My own TDD.") });
    this.#fake.publish("https://github.com/e2e/skills", { "a/SKILL.md": skill("a", "A."), "b/SKILL.md": skill("b", "B.") });
    this.#fake.publish("https://github.com/e2e/notes", { "README.md": "# Notes\n", "docs/plan.md": "# Plan\n" });
  }

  /** How many versions each evolving Skill has. */
  readonly #versions = new Map<string, number>();

  fetch(link: string, commit?: string): Promise<SkillFetch> {
    const name = DEMO_FOLDER.exec(link.trim())?.[1];
    if (name !== undefined && name !== "my-tdd") {
      const versions = this.#versions.get(name) ?? 0;
      if (versions === 0 || (name.includes("evolving") && commit === undefined)) {
        this.#versions.set(name, versions + 1);
        this.#fake.publish(link, demoSkill(name, versions + 1));
      }
    }
    return this.#fake.fetch(link, commit);
  }
}

/**
 * A made-up Skill called `name`: instructions and a notes file, with a script
 * when its name has "scripted". From its second version, an evolving one's
 * SKILL.md says which version it is and a checklist takes the notes' place.
 */
function demoSkill(name: string, version: number): Record<string, string> {
  const description = `Made-up Skill ${name} for the end-to-end tests. Use when a test asks for ${name}.`;
  return {
    "SKILL.md": version === 1 ? skill(name, description) : `${skill(name, description)}\nThis is version ${version}.\n`,
    ...(version === 1 ? { "reference/notes.md": `# Notes for ${name}\n` } : { "reference/checklist.md": `# Checklist for ${name}\n` }),
    ...(name.includes("scripted") && { "scripts/collect.sh": "#!/bin/sh\necho collected\n" }),
  };
}

function skill(name: string, description: string): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`;
}
