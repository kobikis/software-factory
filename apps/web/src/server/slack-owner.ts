import { errorText, isSlackUserId, type ConnectionSecrets, type Foreman } from "@software-factory/foreman";
import { recordConnection, serialQueue, type Env } from "./connection-changes";
import { ENV_OWNER_PROBLEM, SLACK_OWNER_SECRET, SLACK_OWNER_VARIABLE, withSlackOwner, type SlackOwnerDetails } from "./connections";

export interface SlackOwnerOptions {
  readonly foreman: Foreman;
  readonly secrets: ConnectionSecrets;
  /** The env file's values, which win over the Slack card's. */
  readonly env: () => Env;
  /** Whether the env file sets Slack itself (or the fake Slack): its owner then goes there too. */
  readonly slackFromEnv: () => boolean;
  /** The env with connection values filled in: the Slack Surface reads the owner there at every message. */
  readonly connectionEnv: () => Env;
  readonly setConnectionEnv: (env: Env) => void;
}

export type SlackOwnerAnswer = { readonly ok: true } | { readonly ok: false; readonly status: 400 | 409 | 500; readonly error: string };

const NOT_A_MEMBER_ID =
  "That isn't a Slack member ID. In Slack, open your profile, choose ⋯ More, then Copy member ID: it looks like U0123ABCD.";

const SET_IN_ENV = `The env file sets Slack's owner (${SLACK_OWNER_VARIABLE}), which wins over this page. Change it there and restart the factory, or remove it to set the owner here.`;

const SLACK_IN_ENV = `The env file sets Slack, which wins over this page. Set its owner there too, as ${SLACK_OWNER_VARIABLE}, and restart the factory.`;

/**
 * Slack's owner from the Slack card (README "Slack"): the one person the
 * Slack Surface takes Assistant requests and changes from. Kept as a
 * connection secret beside Slack's tokens, handed to the running Surface at
 * once through the connection env, and shown on the card. The env file's
 * `SLACK_OWNER_USER_ID` wins. One change at a time.
 */
export function createSlackOwner(options: SlackOwnerOptions) {
  const { foreman, secrets } = options;
  const inTurn = serialQueue();

  function setInEnv(): boolean {
    return Boolean(options.env()[SLACK_OWNER_VARIABLE]?.trim());
  }

  /** Why the page can't change the owner, if the env file has it. */
  function envRefusal(): SlackOwnerAnswer | undefined {
    if (setInEnv()) return { ok: false, status: 409, error: SET_IN_ENV };
    if (options.slackFromEnv()) return { ok: false, status: 409, error: SLACK_IN_ENV };
    return undefined;
  }

  /** The card's owner details, as the running Surface has them. */
  function details(): SlackOwnerDetails {
    const fromEnv = options.env()[SLACK_OWNER_VARIABLE]?.trim();
    if (fromEnv && !isSlackUserId(fromEnv)) return { ownerProblem: ENV_OWNER_PROBLEM, ownerFromEnv: true };
    const owner = options.connectionEnv()[SLACK_OWNER_VARIABLE];
    if (!isSlackUserId(owner)) return {};
    return { owner, ...(setInEnv() && { ownerFromEnv: true }) };
  }

  /** Gives the Surface the owner (or none), and the card its details, keeping the rest of Slack's state as it is. */
  async function use(owner: string | undefined): Promise<void> {
    options.setConnectionEnv({ ...options.connectionEnv(), [SLACK_OWNER_VARIABLE]: owner });
    const slack = foreman.connections().find((connection) => connection.name === "slack");
    const { changedAt: _changedAt, ...current } = slack ?? { name: "slack" as const, state: "not-connected" as const, details: {} };
    if (current.name !== "slack") return;
    await recordConnection(foreman, { ...current, details: withSlackOwner(current.details, details()) }, "changed");
  }

  return {
    details,

    set(value: string): Promise<SlackOwnerAnswer> {
      return inTurn(async () => {
        const refusal = envRefusal();
        if (refusal !== undefined) return refusal;
        const owner = typeof value === "string" ? value.trim() : "";
        if (!isSlackUserId(owner)) return { ok: false, status: 400, error: NOT_A_MEMBER_ID };
        try {
          await secrets.write(SLACK_OWNER_SECRET, owner);
        } catch (error) {
          return { ok: false, status: 500, error: `Couldn't save Slack's owner: ${errorText(error)}` };
        }
        await use(owner);
        return { ok: true };
      });
    },

    clear(): Promise<SlackOwnerAnswer> {
      return inTurn(async () => {
        const refusal = envRefusal();
        if (refusal !== undefined) return refusal;
        // Slack refuses everyone from now on, even if the Keychain then fails to forget it.
        await use(undefined);
        try {
          await secrets.delete(SLACK_OWNER_SECRET);
        } catch (error) {
          return { ok: false, status: 500, error: `Slack takes requests from no one now, but its owner couldn't be deleted: ${errorText(error)}` };
        }
        return { ok: true };
      });
    },
  };
}

export type SlackOwner = ReturnType<typeof createSlackOwner>;
