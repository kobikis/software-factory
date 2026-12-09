/**
 * Whether the test-only made-up GitHub stands in for GitHub in Settings →
 * Skills (FACTORY_FAKE_SKILL_SOURCE=1), for the end-to-end tests. The one
 * place that reads the flag.
 */
export function fakeSkillSourceOn(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return env.FACTORY_FAKE_SKILL_SOURCE === "1";
}
