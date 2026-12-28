import type { CredentialRequestItem, InboxItem, InboxResolution } from "./inbox.ts";
import { ONBOARDING_FILES } from "./onboarding.ts";
import { ticketRepo, type ConversationMessage, type OrderView, type RunView, type Surface } from "./orders.ts";
import type { ForemanPorts, RunEvent } from "./ports/index.ts";
import { requiredSecrets } from "./run-recipe.ts";
import { errorText } from "./text.ts";
import { ticketName } from "./ticket-ids.ts";

/** The one Role whose Runs may ask for real credentials (ADR-0007). */
export const CREDENTIALS_ROLE = "devops";

/** What secrets per Run need from the Foreman. Everything they change goes through these. */
export interface RunSecretsContext {
  readonly ports: ForemanPorts;
  order(id: string): OrderView | undefined;
  save(order: OrderView): OrderView;
  post(order: OrderView, message: Omit<ConversationMessage, "id" | "at">): Promise<OrderView>;
  openInboxItem(fields: Omit<CredentialRequestItem, "id" | "openedAt">): Promise<void>;
  closeInboxItem(item: InboxItem, fields: Omit<InboxResolution, "at">): Promise<InboxResolution>;
  /** Marks the Run failed and tells the owner why. `retry: false` hands its Ticket to the owner rather than retrying it. */
  failRun(runId: string, reason: string, options?: { readonly retry?: boolean }): Promise<void>;
}

/**
 * Secrets per Run (ADR-0007). A Target Repo's Run Recipe declares the
 * environment variables its app needs; the host secret store holds a dev value
 * and, for some, a production value of each.
 *
 * Implementer and Verifier Runs get the dev values in their environment, read
 * fresh for every Run; read-only Reviewer Runs get none, and may not ask. A devops Run that genuinely needs real credentials asks
 * for them; every request waits in the Inbox. Approving reads the production
 * values from the store and resumes the Run with them for that one turn;
 * denying fails the Run. Nothing remembers an approval, so there is no
 * standing grant. Only secret names ever reach events, the conversation, the
 * Inbox, the tracker or the Brain.
 */
export interface RunSecrets {
  /**
   * The dev values of the Required secrets of `targetRepo` (one of the
   * Order's Target Repos, or a Companion repo's), by name, for a Run's environment.
   * `quiet` reads what there is without telling the conversation what's missing
   * (for values only withheld, not given to a Run).
   */
  devValues(order: OrderView, targetRepo: string, options?: { readonly quiet?: boolean }): Promise<Readonly<Record<string, string>>>;
  /**
   * The same values for code that starts no Run (the Readiness check), with
   * the names that have none. It says nothing, and rejects when they can't be read.
   */
  devSecrets(targetRepo: string): Promise<DevSecrets>;
  /** A Run asked for real credentials. */
  requested(order: OrderView, run: RunView, event: Extract<RunEvent, { type: "RunRequestedCredentials" }>): Promise<void>;
  /** The owner's decision on a credential request. */
  resolve(item: CredentialRequestItem, decision: { approve: boolean; from: Surface; comment: string }): Promise<{ error?: string }>;
}

/** The dev values the secret store has of a repo's Required secrets, by name, and the names it has none for. */
export interface DevSecrets {
  readonly values: Readonly<Record<string, string>>;
  readonly missing: readonly string[];
}

function listed(names: readonly string[]): string {
  return names.join(", ");
}

export function createRunSecrets(context: RunSecretsContext): RunSecrets {
  const { ports } = context;

  /** The Required secrets the Target Repo's approved Run Recipe declares, on its default branch. */
  async function declared(targetRepo: string): Promise<readonly string[]> {
    const recipe = await ports.repoHost.readFile(targetRepo, ONBOARDING_FILES.runRecipe);
    return recipe === undefined ? [] : requiredSecrets(recipe);
  }

  /** Reads the repo's dev values into `values`, and the names without one into `missing`. */
  async function readDevValues(targetRepo: string, values: Record<string, string>, missing: string[]): Promise<void> {
    for (const name of await declared(targetRepo)) {
      const value = await ports.secretStore.read({ targetRepo, name, tier: "dev" });
      if (value === undefined || value === "") missing.push(name);
      else values[name] = value;
    }
  }

  /**
   * Ends a Run the owner won't be asked about, or said no to: the runner stops
   * it, and it fails. A retry would only ask again, so its Ticket goes to the owner.
   */
  async function refuse(runId: string, reason: string): Promise<void> {
    try {
      await ports.agentRunner.stopRun(runId);
    } catch (error) {
      console.error(`Foreman could not stop Run ${runId}`, error);
    }
    await context.failRun(runId, reason, { retry: false });
  }

  return {
    async devValues(order, targetRepo, options = {}) {
      const values: Record<string, string> = {};
      const missing: string[] = [];
      // A Companion repo's (#203) are its own, named as its.
      const whose = order.targetRepos.includes(targetRepo) ? "" : ` of the Companion repo ${targetRepo}`;
      try {
        await readDevValues(targetRepo, values, missing);
      } catch (error) {
        if (options.quiet === true) return values;
        await context.post(context.order(order.id)!, {
          author: "Factory",
          text: `Couldn't read the Run Recipe's secrets${whose}, so the Run starts without them: ${errorText(error)}`,
        });
        return {};
      }
      if (missing.length > 0 && options.quiet !== true) {
        await context.post(context.order(order.id)!, {
          author: "Factory",
          text: `The secret store has no dev value for ${listed(missing)}${whose}, so the Run starts without it. Add one to the secret store (see the README's "Secrets per Run").`,
        });
      }
      return values;
    },

    async devSecrets(targetRepo) {
      const values: Record<string, string> = {};
      const missing: string[] = [];
      await readDevValues(targetRepo, values, missing);
      return { values, missing };
    },

    async requested(order, run, event) {
      const names = [...new Set(event.secrets)];
      if (run.reviewer === true) {
        await refuse(
          run.id,
          `it asked for real credentials (${listed(names)}), but a read-only Reviewer Run gets no secrets at all.`,
        );
        return;
      }
      if (run.role !== CREDENTIALS_ROLE) {
        await refuse(
          run.id,
          `it asked for real credentials (${listed(names)}), but only a devops Run may ask for real credentials. ${run.role.toUpperCase()} Runs get dev and test values only.`,
        );
        return;
      }
      // A Ticket's Run asks for its own Target Repo's credentials.
      const targetRepo = ticketRepo(order, run.ticketId);
      let declaredNames: readonly string[];
      try {
        declaredNames = await declared(targetRepo);
      } catch (error) {
        await refuse(run.id, `it asked for real credentials, but the Run Recipe couldn't be read: ${errorText(error)}`);
        return;
      }
      const undeclared = names.filter((name) => !declaredNames.includes(name));
      if (names.length === 0 || undeclared.length > 0) {
        await refuse(
          run.id,
          names.length === 0
            ? "it asked for real credentials without naming any."
            : `it asked for ${listed(undeclared)}, which are not among the Run Recipe's Required secrets.`,
        );
        return;
      }
      const ticket = run.ticketId === undefined ? undefined : order.tickets.find((candidate) => candidate.id === run.ticketId);
      const waiting = context.save({
        ...order,
        runs: order.runs.map((candidate) => (candidate.id === run.id ? { ...candidate, status: "WaitingOnOwner" } : candidate)),
      });
      await context.openInboxItem({
        kind: "CredentialRequest",
        orderId: waiting.id,
        title: `Grant real credentials (${listed(names)}) to the ${run.role.toUpperCase()} Run${ticket ? ` on Ticket ${ticketName(order, ticket.id)}: ${ticket.title}` : ""}`,
        runId: run.id,
        ...(run.ticketId !== undefined && { ticketId: run.ticketId }),
        targetRepo,
        secrets: names,
        reason: event.reason.trim(),
      });
    },

    async resolve(item, { approve, from, comment }) {
      if (!approve) {
        await context.closeInboxItem(item, { outcome: "Rejected", from, ...(comment !== "" && { comment }) });
        const denied = `The owner denied real credentials (${listed(item.secrets)})`;
        await refuse(item.runId, comment === "" ? `${denied}.` : `${denied}: ${comment}`);
        return {};
      }

      // Read only now, after the owner said yes, and hand straight to the Run: nothing keeps the values.
      const secrets: Record<string, string> = {};
      const missing: string[] = [];
      try {
        for (const name of item.secrets) {
          const value = await ports.secretStore.read({ targetRepo: item.targetRepo, name, tier: "production" });
          if (value === undefined || value === "") missing.push(name);
          else secrets[name] = value;
        }
      } catch (error) {
        return { error: `Couldn't read the production credentials from the secret store: ${errorText(error)}` };
      }
      if (missing.length > 0) {
        return {
          error: `The secret store has no production value for ${listed(missing)}. Add it and approve again, or deny the request.`,
        };
      }

      const order = context.order(item.orderId)!;
      context.save({
        ...order,
        runs: order.runs.map((run) => (run.id === item.runId ? { ...run, status: "Running" } : run)),
      });
      await context.closeInboxItem(item, { outcome: "Approved", from });
      const reply = [
        `The owner approved real credentials for ${listed(item.secrets)}. They are in your environment for this turn only; ask again if a later turn needs them.`,
        "They are production credentials: use them only for what you asked them for, and never print, log or commit them.",
      ].join(" ");
      try {
        await ports.agentRunner.resumeRun(item.runId, reply, { secrets });
      } catch (error) {
        await context.failRun(item.runId, `Could not resume the Run: ${errorText(error)}`);
      }
      return {};
    },
  };
}
