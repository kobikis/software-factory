/**
 * Whether the test-only fake GitHub stands in for GitHub for the Assistant
 * (FACTORY_FAKE_GITHUB_ASSISTANT=1): the card's token check and the API the
 * Assistant gateway reads, for the end-to-end tests. The one place that reads the flag.
 */
export function fakeGitHubAssistantOn(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return env.FACTORY_FAKE_GITHUB_ASSISTANT === "1";
}
