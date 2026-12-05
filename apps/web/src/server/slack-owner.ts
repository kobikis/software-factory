import { errorText, isSlackUserId, type ConnectionChangeReason, type ConnectionSecrets, type Foreman } from "@software-factory/foreman";
import type { OwnershipClaim } from "@software-factory/slack";
import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { recordConnection, serialQueue, type Env } from "./connection-changes";
import { ENV_OWNER_PROBLEM, SLACK_OWNER_SECRET, SLACK_OWNER_VARIABLE, withSlackOwner, type SlackOwnerDetails } from "./connections";

export interface SlackOwnerOptions {
  readonly foreman: Foreman;
  readonly secrets: ConnectionSecrets;
  /** The env file's values: its SLACK_OWNER_USER_ID wins over the Slack card's. */
  readonly env: () => Env;
  /** The env with connection values filled in: the Slack Surface reads the owner there at every message. */
  readonly connectionEnv: () => Env;
  readonly setConnectionEnv: (env: Env) => void;
  /** A Slack user's name, for the card; undefined when Slack won't say. */
  readonly userName?: (userId: string) => Promise<string | undefined>;
  /** Milliseconds since the epoch; tests pass their own clock. */
  readonly now?: () => number;
  /** A new claim's code; tests plant their own. */
  readonly newCode?: () => string;
}

export type SlackOwnerAnswer = { readonly ok: true } | { readonly ok: false; readonly status: 400 | 409 | 500; readonly error: string };

/**
 * A claim started from the card: the code, shown there only, and when it
 * expires. `confirm` on a refusal means an owner is set, and the card must
 * ask before replacing them.
 */
export type ClaimStart =
  | { readonly ok: true; readonly code: string; readonly expiresAt: string }
  | { readonly ok: false; readonly status: 409; readonly error: string; readonly confirm?: true };

/** How long a claim's code works. */
export const CLAIM_MINUTES = 10;

/** Wrong codes, from anyone, that cancel a claim. */
export const MAX_WRONG_CLAIMS = 5;

const NOT_A_MEMBER_ID =
  "That isn't a Slack member ID. In Slack, open your profile, choose ⋯ More, then Copy member ID: it looks like U0123ABCD.";

const SET_IN_ENV = `The env file sets Slack's owner (${SLACK_OWNER_VARIABLE}), which wins over this page. Change it there and restart the factory, or remove it to set the owner here.`;

/** Six random digits, from the system's secure random source. */
function randomCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

/**
 * The claim in progress: the code only as a keyed hash (the key, like the
 * hash, lives in this process's memory only), when it expires, and how many
 * wrong codes it has had.
 */
interface Claim {
  readonly key: Buffer;
  readonly hash: Buffer;
  readonly expiresAt: number;
  wrong: number;
}

function codeHash(key: Buffer, code: string): Buffer {
  return createHmac("sha256", key).update(code).digest();
}

/**
 * Slack's owner from the Slack card (README "Slack"): the one person the
 * Slack Surface takes Assistant requests and changes from. Typed as a member
 * ID, or claimed: the card starts a claim and shows a one-time code, and
 * whoever DMs the bot `claim <code>` becomes the owner. Kept as a connection
 * secret beside Slack's tokens, handed to the running Surface at once through
 * the connection env, and shown on the card with the owner's Slack name. The
 * env file's `SLACK_OWNER_USER_ID` wins; Slack's tokens coming from the env
 * file don't stop the card. One change at a time.
 *
 * The code is never kept, logged or recorded: only its hash, in memory. It
 * works once, for CLAIM_MINUTES; a new claim cancels it, and so do
 * MAX_WRONG_CLAIMS wrong codes, the code said anywhere but a DM, and typing
 * or clearing the owner.
 */
export function createSlackOwner(options: SlackOwnerOptions) {
  const { foreman, secrets } = options;
  const now = options.now ?? Date.now;
  const newCode = options.newCode ?? randomCode;
  const inTurn = serialQueue();
  let claim: Claim | undefined;
  /** The owner's Slack name, once Slack told it. */
  let named: { readonly owner: string; readonly name: string } | undefined;

  function setInEnv(): boolean {
    return Boolean(options.env()[SLACK_OWNER_VARIABLE]?.trim());
  }

  function envRefusal(): { ok: false; status: 409; error: string } | undefined {
    return setInEnv() ? { ok: false, status: 409, error: SET_IN_ENV } : undefined;
  }

  function currentOwner(): string | undefined {
    const owner = options.connectionEnv()[SLACK_OWNER_VARIABLE];
    return isSlackUserId(owner) ? owner : undefined;
  }

  /** The card's owner details, as the running Surface has them. */
  function details(): SlackOwnerDetails {
    const fromEnv = options.env()[SLACK_OWNER_VARIABLE]?.trim();
    if (fromEnv && !isSlackUserId(fromEnv)) return { ownerProblem: ENV_OWNER_PROBLEM, ownerFromEnv: true };
    const owner = currentOwner();
    if (owner === undefined) return {};
    return { owner, ...(named?.owner === owner && { ownerName: named.name }), ...(setInEnv() && { ownerFromEnv: true }) };
  }

  /** Asks Slack the owner's name; Slack being down or refusing leaves the card with the member ID. */
  async function lookUpName(): Promise<string | undefined> {
    const owner = currentOwner();
    if (owner === undefined || options.userName === undefined) return undefined;
    if (named?.owner === owner) return named.name;
    let name: string | undefined;
    try {
      name = await options.userName(owner);
    } catch (error) {
      console.error(`Couldn't ask Slack the owner's name: ${errorText(error)}`);
    }
    if (name !== undefined && currentOwner() === owner) named = { owner, name };
    return name;
  }

  /** Gives the Surface the owner (or none), and the card its details, keeping the rest of Slack's state as it is. */
  async function use(owner: string | undefined, reason: ConnectionChangeReason): Promise<void> {
    options.setConnectionEnv({ ...options.connectionEnv(), [SLACK_OWNER_VARIABLE]: owner });
    await lookUpName();
    const slack = foreman.connections().find((connection) => connection.name === "slack");
    const { changedAt: _changedAt, ...current } = slack ?? { name: "slack" as const, state: "not-connected" as const, details: {} };
    if (current.name !== "slack") return;
    await recordConnection(foreman, { ...current, details: withSlackOwner(current.details, details()) }, reason);
  }

  /** The owner's name and member ID, as the card's confirmation names them. */
  function ownerWords(owner: string): string {
    return named?.owner === owner ? `${named.name} (${owner})` : owner;
  }

  return {
    details,
    lookUpName,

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
        claim = undefined;
        await use(owner, "owner-typed");
        return { ok: true };
      });
    },

    clear(): Promise<SlackOwnerAnswer> {
      return inTurn(async () => {
        const refusal = envRefusal();
        if (refusal !== undefined) return refusal;
        claim = undefined;
        // Slack refuses everyone from now on, even if the Keychain then fails to forget it.
        await use(undefined, "owner-cleared");
        try {
          await secrets.delete(SLACK_OWNER_SECRET);
        } catch (error) {
          return { ok: false, status: 500, error: `Slack takes requests from no one now, but its owner couldn't be deleted: ${errorText(error)}` };
        }
        return { ok: true };
      });
    },

    /** Starts a claim, cancelling any earlier one. With an owner set, only once the card confirmed replacing them (`replace`). */
    startClaim({ replace = false }: { readonly replace?: boolean }): Promise<ClaimStart> {
      return inTurn(async () => {
        const refusal = envRefusal();
        if (refusal !== undefined) return refusal;
        claim = undefined;
        const owner = currentOwner();
        if (owner !== undefined && !replace) {
          await lookUpName();
          return {
            ok: false,
            status: 409,
            confirm: true,
            error: `Replace the current owner? ${ownerWords(owner)} owns this factory. Confirm to start a claim that replaces them.`,
          };
        }
        const code = newCode();
        const key = randomBytes(32);
        const expiresAt = now() + CLAIM_MINUTES * 60_000;
        claim = { key, hash: codeHash(key, code), expiresAt, wrong: 0 };
        return { ok: true, code, expiresAt: new Date(expiresAt).toISOString() };
      });
    },

    /** Cancels the claim in progress, if any. */
    cancelClaim(): Promise<SlackOwnerAnswer> {
      return inTurn(async () => {
        claim = undefined;
        return { ok: true };
      });
    },

    /**
     * Someone sent the bot `claim <code>`. Only a DM with the claim's code,
     * before it expires, makes them the owner; anything else is refused the
     * same way, so the answer says nothing about the claim.
     */
    claim({ userId, code, direct }: OwnershipClaim): Promise<"claimed" | "refused"> {
      return inTurn(async () => {
        const current = claim;
        if (current === undefined || !isSlackUserId(userId) || setInEnv()) return "refused";
        if (now() >= current.expiresAt) {
          claim = undefined;
          return "refused";
        }
        const matches = timingSafeEqual(codeHash(current.key, String(code).trim()), current.hash);
        if (!direct) {
          // Said where others read it: whoever saw it could claim with it.
          if (matches) claim = undefined;
          else current.wrong += 1;
        } else if (!matches) {
          current.wrong += 1;
        }
        if (current.wrong >= MAX_WRONG_CLAIMS) claim = undefined;
        if (!direct || !matches) return "refused";
        claim = undefined;
        try {
          await secrets.write(SLACK_OWNER_SECRET, userId);
        } catch (error) {
          console.error(`Couldn't store Slack's claimed owner: ${errorText(error)}`);
          return "refused";
        }
        await use(userId, "owner-claimed");
        return "claimed";
      });
    },
  };
}

export type SlackOwner = ReturnType<typeof createSlackOwner>;
