/**
 * The Assistant's GitHub notifications (README "GitHub for the Assistant"):
 * what is waiting on the owner, such as review requests and mentions,
 * read-only. GitHub's notifications API takes classic tokens only, so the
 * Assistant gateway holds a second token for it, with nothing but the
 * `notifications` scope, and uses it for `GET /notifications` alone. This
 * interface can't mark anything read or unsubscribe: it only lists.
 */
import { NotConnectedError } from "./connectors.ts";
import { demoGitHubItems } from "./github-connector.ts";
import { gatewayGitHubGet, GitHubGatewayDownError, type GatewayGitHubOptions, type GatewayGitHubRefusals, type Json } from "./github-gateway-connector.ts";

/** One unread notification: why it reached the owner, where and what, never its contents. */
export interface GitHubNotification {
  /** GitHub's thread id. */
  readonly id: string;
  /** GitHub's reason, e.g. `review_requested`, `mention`, `team_mention`, `assign`, `author`, `comment`, `subscribed`. */
  readonly reason: string;
  /** `owner/name`. */
  readonly repo: string;
  /** What it is about: an issue, a pull request, or something else (a release, a discussion, a CI run…). */
  readonly kind: "issue" | "pr" | "other";
  readonly title: string;
  /** A page on github.com a person can open. */
  readonly link: string;
  /** ISO-8601. */
  readonly updatedAt: string;
}

export interface GitHubNotificationsConnector {
  /** The owner's unread notifications, newest first. */
  unread(limit?: number): Promise<readonly GitHubNotification[]>;
}

export const DEFAULT_NOTIFICATIONS_LIMIT = 50;

/** GitHub's reasons for a review request, and for a mention of the owner or their team. */
export const REVIEW_REQUEST_REASONS: readonly string[] = ["review_requested"];
export const MENTION_REASONS: readonly string[] = ["mention", "team_mention"];

/** A notification's reason in the owner's words: "Review requested", "Mentioned"… */
export function notificationReasonWords(reason: string): string {
  const words: Readonly<Record<string, string>> = {
    review_requested: "Review requested",
    mention: "Mentioned",
    team_mention: "Your team was mentioned",
    assign: "Assigned to you",
    author: "On something you opened",
    comment: "You commented",
    state_change: "Its state changed",
    subscribed: "Watching",
    ci_activity: "CI activity",
    security_alert: "Security alert",
  };
  const said = words[reason] ?? reason.replaceAll("_", " ");
  return said.charAt(0).toUpperCase() + said.slice(1);
}

/** One notification on one line: why, where, what and its link. */
export function notificationLine(notification: GitHubNotification): string {
  return `${notificationReasonWords(notification.reason)}: ${notification.repo}: ${notification.title} ${notification.link}`;
}

/** Where the owner can connect notifications. */
export const CONNECT_GITHUB_NOTIFICATIONS_HINT =
  "The owner can add a notifications token on the GitHub for the Assistant card, on the factory's Connections page (Settings → Connections).";

const NOT_CONNECTED = "GitHub notifications aren't connected, so I can't list your review requests and mentions.";

/** No notifications token: every lookup says notifications aren't connected. */
export const NO_GITHUB_NOTIFICATIONS: GitHubNotificationsConnector = {
  unread: async () => {
    throw new NotConnectedError(NOT_CONNECTED, CONNECT_GITHUB_NOTIFICATIONS_HINT);
  },
};

/** GitHub refused the notifications token: revoked, expired or deleted. Like having none, every lookup says so. */
export class GitHubNotificationsRefusedError extends NotConnectedError {
  constructor() {
    super(
      "GitHub refused the Assistant's notifications token: it was revoked, has expired or was deleted.",
      "The owner can add a new notifications token on the GitHub for the Assistant card (Settings → Connections).",
    );
    this.name = "GitHubNotificationsRefusedError";
  }
}

/** A notifications token the Assistant holds, with a gateway that isn't running: every lookup says so. */
export const GITHUB_NOTIFICATIONS_GATEWAY_DOWN: GitHubNotificationsConnector = {
  unread: async () => {
    throw new GitHubGatewayDownError();
  },
};

/** Notifications in memory, for tests and the demo. */
export class InMemoryGitHubNotifications implements GitHubNotificationsConnector {
  readonly #notifications: readonly GitHubNotification[];
  constructor(notifications: readonly GitHubNotification[] = []) {
    this.#notifications = structuredClone(notifications);
  }

  async unread(limit = DEFAULT_NOTIFICATIONS_LIMIT): Promise<readonly GitHubNotification[]> {
    return this.#notifications.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit);
  }
}

/** A made-up comment and mention on the demo's pull request and issue (demoGitHubItems), for trying the Assistant without a GitHub token. */
export function demoGitHubNotifications(): GitHubNotificationsConnector {
  // No review request: the demo's urgent news is its mail alone, which the end-to-end tests count on.
  const reasons: Readonly<Record<string, string>> = { pr: "comment", issue: "mention" };
  return new InMemoryGitHubNotifications(
    demoGitHubItems().map((item, at) => ({
      id: `demo-${at + 1}`,
      reason: reasons[item.kind]!,
      repo: item.repo,
      kind: item.kind,
      title: item.title,
      link: item.link,
      updatedAt: item.updatedAt,
    })),
  );
}

/** The notifications token's refusals: GitHub refusing it, and the gateway holding none, which means notifications aren't connected. */
const NOTIFICATIONS_TOKEN: GatewayGitHubRefusals = {
  refusedBy: "github-notifications-refused",
  refused: () => new GitHubNotificationsRefusedError(),
  notHeld: () => new NotConnectedError(NOT_CONNECTED, CONNECT_GITHUB_NOTIFICATIONS_HINT),
};

/** The owner's notifications through the Assistant gateway, which holds the notifications token. `onRefused` is about that token. */
export class GatewayGitHubNotifications implements GitHubNotificationsConnector {
  readonly #options: GatewayGitHubOptions;

  constructor(options: GatewayGitHubOptions) {
    this.#options = options;
  }

  async unread(limit = DEFAULT_NOTIFICATIONS_LIMIT): Promise<readonly GitHubNotification[]> {
    const path = `/notifications?${new URLSearchParams({ per_page: String(Math.min(Math.max(1, limit), 50)) })}`;
    const body = await gatewayGitHubGet(this.#options, path, NOTIFICATIONS_TOKEN);
    if (!Array.isArray(body)) throw new Error("GitHub gave no list of notifications.");
    return (body as Json[])
      .filter((thread) => thread.unread !== false)
      .map(notificationOf)
      .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .slice(0, limit);
  }
}

/** One notification thread as the Assistant sees it, with the API's link turned into one a person can open. */
function notificationOf(thread: Json): GitHubNotification {
  const subject = (thread.subject ?? {}) as Json;
  const repository = (thread.repository ?? {}) as Json;
  const repo = String(repository.full_name ?? "");
  const kind = subject.type === "PullRequest" ? "pr" : subject.type === "Issue" ? "issue" : "other";
  const number = /\/(?:pulls|issues)\/(\d+)$/.exec(String(subject.url ?? ""))?.[1];
  const repoPage = typeof repository.html_url === "string" ? repository.html_url : `https://github.com/${repo}`;
  const link = kind !== "other" && number !== undefined ? `https://github.com/${repo}/${kind === "pr" ? "pull" : "issues"}/${number}` : repoPage;
  return {
    id: String(thread.id ?? ""),
    reason: String(thread.reason ?? ""),
    repo,
    kind,
    title: String(subject.title ?? ""),
    link,
    updatedAt: String(thread.updated_at ?? ""),
  };
}
