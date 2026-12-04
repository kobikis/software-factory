import type { CommandResult, ResolveInboxItem } from "./commands.ts";
import type { ForemanContext } from "./context.ts";
import type { CreateRepoItem } from "./inbox.ts";
import type { OrderView, Surface } from "./orders.ts";
import type { RepoHost } from "./ports/index.ts";

/** What creating missing Target Repos needs from the Foreman it runs in. */
export interface CreateRepoHost extends Pick<ForemanContext, "now" | "post" | "openInboxItem" | "closeInboxItem"> {
  readonly repoHost: RepoHost;
  order(orderId: string): OrderView;
  /** Starts the Order where a new one starts: queued behind its repo's other Orders, or Onboarding or grilling. */
  start(order: OrderView): Promise<void>;
  abandon(order: OrderView, from: Surface): Promise<void>;
}

/** How the Target Repo stands before an Order starts on it. */
export type RepoStanding = { readonly ok: true; readonly missing: boolean } | { readonly ok: false; readonly error: string };

/** A GitHub account or organisation name: letters, digits and single hyphens inside, at most 39. */
const GITHUB_OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
/** A GitHub repo name: letters, digits, `.`, `_` and `-`, at most 100, and not `.` or `..`. */
const GITHUB_REPO = /^(?!\.{1,2}$)[\w.-]{1,100}$/;

/** True for `local/…`, a Local repo's name, which never lives on GitHub. */
function isLocalRepoName(targetRepo: string): boolean {
  return targetRepo.startsWith("local/");
}

/**
 * A GitHub Target Repo that doesn't exist yet. The Foreman checks before an
 * Order starts: a repo the factory's login couldn't create, or a name GitHub
 * wouldn't take, is refused up front. Otherwise the Order waits in Intake on a
 * CreateRepo item, because a typo would make a stray repo. Create makes the
 * repo through the RepoHost (never an agent) and the Order starts; Cancel
 * abandons it.
 */
export function createRepoCreation(host: CreateRepoHost) {
  return {
    /** Whether the Order may start on `targetRepo`, and whether the owner must first be asked to create it. */
    async standing(targetRepo: string): Promise<RepoStanding> {
      if (isLocalRepoName(targetRepo)) return { ok: true, missing: false };
      const [owner = "", name = ""] = targetRepo.split("/");
      try {
        if (await host.repoHost.repoExists(targetRepo)) return { ok: true, missing: false };
        if (!GITHUB_OWNER.test(owner) || !GITHUB_REPO.test(name)) {
          return { ok: false, error: `${targetRepo} isn't a valid GitHub repo name.` };
        }
        if (!(await host.repoHost.canCreateRepoIn(owner))) {
          return {
            ok: false,
            error: `${targetRepo} doesn't exist on GitHub, and the factory's GitHub login can't create repos in ${owner}.`,
          };
        }
      } catch (error) {
        return { ok: false, error: `Couldn't check ${targetRepo} on GitHub: ${error instanceof Error ? error.message : String(error)}` };
      }
      return { ok: true, missing: true };
    },

    /** The new Order's repo is missing: it waits on the owner's Create or Cancel. */
    async ask(order: OrderView): Promise<void> {
      await host.openInboxItem({
        kind: "CreateRepo",
        orderId: order.id,
        targetRepo: order.targetRepo,
        title: `${order.targetRepo} doesn't exist on GitHub. Create it as a private repo?`,
      });
      await host.post(order, {
        author: "Factory",
        text: `${order.targetRepo} doesn't exist on GitHub, so the Order waits in the Inbox: create it, or cancel the Order.`,
      });
    },

    async resolve(item: CreateRepoItem, command: ResolveInboxItem): Promise<CommandResult<ResolveInboxItem>> {
      const order = host.order(item.orderId);
      if (command.decision === "reject") {
        await host.closeInboxItem(item, { outcome: "Rejected", from: command.from });
        const cancelled = await host.post(order, {
          author: "Factory",
          text: `Cancelled: ${item.targetRepo} doesn't exist on GitHub, and the owner chose not to create it.`,
          from: command.from,
        });
        await host.abandon(cancelled, command.from);
        return { ok: true, orderId: order.id };
      }
      try {
        await host.repoHost.createRepo({ targetRepo: item.targetRepo, description: oneLine(order.request) });
      } catch (error) {
        // The item stays open: the owner can try again, or cancel.
        return { ok: false, error: `Couldn't create ${item.targetRepo}: ${error instanceof Error ? error.message : String(error)}` };
      }
      await host.closeInboxItem(item, { outcome: "Approved", from: command.from });
      const created = await host.post(order, {
        author: "Factory",
        text: `Created ${item.targetRepo} on GitHub as a private repo.`,
        from: command.from,
      });
      await host.start(created);
      return { ok: true, orderId: order.id };
    },
  };
}

/** GitHub keeps a repo's description to one short line. */
function oneLine(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= 350 ? line : `${line.slice(0, 349)}…`;
}
