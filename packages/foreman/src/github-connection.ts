/**
 * The words and links of GitHub for the Assistant's card on the Connections
 * page (README "GitHub for the Assistant"): the fine-grained token the owner
 * makes, the permissions it should have, and why a pasted token is refused.
 */
import { listed } from "./text.ts";

/** Where the owner makes a fine-grained personal access token. */
export const GITHUB_TOKEN_PAGE = "https://github.com/settings/personal-access-tokens/new";
/** GitHub's guide to fine-grained personal access tokens. */
export const GITHUB_TOKEN_GUIDE = "https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/managing-your-personal-access-tokens#creating-a-fine-grained-personal-access-token";

/** The repository permissions the card asks for, as GitHub's token page names them. Write is only for comments and issues the owner approves. */
export const GITHUB_ASSISTANT_PERMISSIONS = [
  { name: "Issues", access: "Read and write" },
  { name: "Pull requests", access: "Read and write" },
  { name: "Contents", access: "Read-only" },
  { name: "Actions", access: "Read-only" },
  { name: "Commit statuses", access: "Read-only" },
  { name: "Metadata", access: "Read-only" },
] as const;

/** What the card says of the asked permissions: the factory never checks a token for more than them, so it asks the owner not to give more. */
export const GITHUB_PERMISSIONS_NOTE =
  "The factory uses this token only for the reads listed above and for comments and issues you approve; give it no more than these permissions.";

/**
 * The reads the factory checks a token can make, one per asked permission, by
 * its short name on the card's details. Write on Issues and Pull requests is
 * asked for but never checked: checking it would mean writing.
 */
export const GITHUB_CHECKED_PERMISSIONS = ["metadata", "issues", "pulls", "contents", "actions", "statuses"] as const;
export type GitHubCheckedPermission = (typeof GITHUB_CHECKED_PERMISSIONS)[number];

export const GITHUB_PERMISSION_WORDS: Readonly<Record<GitHubCheckedPermission, string>> = {
  metadata: "Metadata",
  issues: "Issues",
  pulls: "Pull requests",
  contents: "Contents",
  actions: "Actions",
  statuses: "Commit statuses",
};

/** Why a pasted token isn't saved, in one word. */
export type GitHubTokenProblem =
  | { readonly problem: "not-a-token" }
  | { readonly problem: "refused" }
  | { readonly problem: "classic" }
  | { readonly problem: "no-repos" }
  | { readonly problem: "unreachable" };

/** The owner's words for why a token isn't saved. They never repeat the token. */
export function githubTokenMessage(refusal: GitHubTokenProblem): string {
  switch (refusal.problem) {
    case "not-a-token":
      return "That isn't a GitHub personal access token: a fine-grained one starts with github_pat_.";
    case "refused":
      return "GitHub refused this token: it's wrong, expired or revoked. Make a new one and paste it.";
    case "classic":
      return "That's a classic token, which reaches every repo you can. Make a fine-grained token instead, for only the repos the Assistant should read.";
    case "no-repos":
      return "This token reaches no repos. Edit it on GitHub and pick the repos the Assistant should read.";
    case "unreachable":
      return "GitHub didn't answer, so nothing was saved. Try again in a moment.";
  }
}

/**
 * Where the owner makes the optional notifications token: a classic token
 * (GitHub's notifications API takes no fine-grained one), with only the
 * `notifications` scope ticked.
 */
export const GITHUB_NOTIFICATIONS_TOKEN_PAGE = "https://github.com/settings/tokens/new?scopes=notifications&description=Software%20Factory%20Assistant%20notifications";

/** Why a pasted notifications token isn't saved, in one word. */
export type GitHubNotificationsTokenProblem =
  | { readonly problem: "not-a-token" }
  | { readonly problem: "fine-grained" }
  | { readonly problem: "refused" }
  | { readonly problem: "beyond"; readonly scopes: readonly string[] }
  | { readonly problem: "no-notifications" }
  | { readonly problem: "other-account"; readonly login: string; readonly expected: string }
  | { readonly problem: "unreachable" };

/** The owner's words for why a notifications token isn't saved. They never repeat the token. */
export function githubNotificationsTokenMessage(refusal: GitHubNotificationsTokenProblem): string {
  switch (refusal.problem) {
    case "not-a-token":
      return "That isn't a GitHub classic personal access token: one starts with ghp_.";
    case "fine-grained":
      return "That's a fine-grained token, and GitHub's notifications API takes classic tokens only. Make a classic token with only the notifications scope.";
    case "refused":
      return "GitHub refused this token: it's wrong, expired or revoked. Make a new one and paste it.";
    case "beyond":
      return `This token can do more than read notifications (${listed(refusal.scopes)}). Make a new classic token with only the notifications scope.`;
    case "no-notifications":
      return "This token can't read notifications. Make a new classic token with only the notifications scope.";
    case "other-account":
      return `This token is @${refusal.login}'s, but the Assistant's GitHub token is @${refusal.expected}'s. Make the notifications token on the same account.`;
    case "unreachable":
      return "GitHub didn't answer, so nothing was saved. Try again in a moment.";
  }
}
