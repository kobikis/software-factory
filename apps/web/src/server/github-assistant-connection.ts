import { setConnectionEnv } from "./connection-env";
import { getConnectionSecrets } from "./connection-secrets";
import { fakeGitHubApi, getFakeGitHub } from "./fake-github";
import { fakeGitHubAssistantOn } from "./fake-github-flag";
import { getForeman, restartAssistant } from "./foreman";
import { createGitHubAssistantConnection, type GitHubAssistantConnection } from "./github-assistant";
import { githubApi } from "./github-token-check";

// One per server, on globalThis like the Foreman, so dev-mode reloads keep its queue.
const holder = globalThis as typeof globalThis & { __softwareFactoryGitHubAssistant?: GitHubAssistantConnection };

/**
 * GitHub for the Assistant's server side (README "GitHub for the Assistant"):
 * the Assistant's token in the connection secrets, GitHub itself for the
 * card's check (or the test-only fake GitHub with
 * FACTORY_FAKE_GITHUB_ASSISTANT=1), and the Assistant restarted when the token changes.
 */
export function getGitHubAssistantConnection(): GitHubAssistantConnection {
  holder.__softwareFactoryGitHubAssistant ??= createGitHubAssistantConnection({
    foreman: getForeman(),
    secrets: getConnectionSecrets(),
    env: () => process.env,
    setConnectionEnv,
    restartAssistant,
    api: fakeGitHubAssistantOn() ? fakeGitHubApi(getFakeGitHub()) : githubApi(),
    now: () => new Date(),
  });
  return holder.__softwareFactoryGitHubAssistant;
}
