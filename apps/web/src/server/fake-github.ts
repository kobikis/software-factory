import { FakeGitHub } from "@software-factory/assistant/fake-github";
import type { GitHubApi } from "./github-token-check";

/**
 * The test-only fake GitHub on the factory's server
 * (FACTORY_FAKE_GITHUB_ASSISTANT=1): one per process, shared by the card's
 * token check (in-process) and the route the Assistant gateway reads
 * (`/api/fake-github/api/*`, ASSISTANT_GITHUB_API_BASE).
 */

const holder = globalThis as typeof globalThis & { __softwareFactoryFakeGitHub?: FakeGitHub };

export function getFakeGitHub(): FakeGitHub {
  holder.__softwareFactoryFakeGitHub ??= new FakeGitHub();
  return holder.__softwareFactoryFakeGitHub;
}

/** The card's GitHub API, answered by a fake GitHub in this process. */
export function fakeGitHubApi(github: FakeGitHub): GitHubApi {
  return async ({ method, path, query }, token) => {
    const { status, headers, body } = github.handle({ method, path, query: new URLSearchParams(query), authorization: `Bearer ${token}` });
    const scopes = headers["x-oauth-scopes"];
    return { status, ...(scopes !== undefined && { oauthScopes: scopes }), body };
  };
}
