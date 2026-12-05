/**
 * Whether the test-only fake Google stands in for Google for the Assistant
 * (FACTORY_FAKE_GOOGLE_ASSISTANT=1): its consent page, its token refresh and
 * its read-only APIs, for the end-to-end tests. The one place that reads the flag.
 */
export function fakeGoogleAssistantOn(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return env.FACTORY_FAKE_GOOGLE_ASSISTANT === "1";
}
