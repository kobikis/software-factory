import { errorText, isSlackUserId, NOT_A_SLACK_MEMBER_ID, type ConnectionChangeReason, type ConnectionSecrets, type Foreman } from "@software-factory/foreman";
import type { OwnershipClaim } from "@software-factory/slack";
import { recordConnection, serialQueue, type Env } from "./connection-changes";
import { ENV_OWNER_PROBLEM, SLACK_OWNER_SECRET, SLACK_OWNER_VARIABLE, withSlackOwner, type SlackOwnerDetails } from "./connections";
import { createOneTimeCode, ONE_TIME_CODE_WRONG_TRIES, SIX_DIGITS } from "./one-time-code";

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

/**
 * Why a `claim <code>` was refused, as the factory's log and the Slack card
 * say it. The sender is told the same thing whatever the reason, and none of
 * these hold the code or who sent it.
 */
export const CLAIM_REFUSALS = {
  noClaim: "A claim code reached the bot, but no claim was running. Start one here first: restarting the factory cancels a claim.",
  expired: "The code reached the bot after it expired. Claim again for a new one.",
  wrong: (triesLeft: number) => `Someone sent the bot a wrong code. ${triesLeft} ${triesLeft === 1 ? "try" : "tries"} left before the claim is cancelled.`,
  voided: `The bot got ${ONE_TIME_CODE_WRONG_TRIES} wrong codes, so the claim is cancelled. Claim again for a new one.`,
  notDirect: "The code was posted outside a direct message, so it no longer works: others may have seen it. Claim again and DM the new code to the bot.",
  notMember: "The code came from someone Slack didn't name as a member. Claim again and DM the code from your own account.",
  setInEnv: `The env file sets Slack's owner (${SLACK_OWNER_VARIABLE}), so claims are refused.`,
  notSaved: "The code was right, but the owner couldn't be saved. See the factory's log, then claim again.",
} as const;

const SET_IN_ENV = `The env file sets Slack's owner (${SLACK_OWNER_VARIABLE}), which wins over this page. Change it there and restart the factory, or remove it to set the owner here.`;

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
 * The code is a one-time code (one-time-code.ts: six digits, kept only as a
 * keyed hash, once, for 10 minutes, void after 5 wrong tries); a new claim
 * cancels it, and so do the code said anywhere but a DM, and typing or
 * clearing the owner.
 */
export function createSlackOwner(options: SlackOwnerOptions) {
  const { foreman, secrets } = options;
  const inTurn = serialQueue();
  const claim = createOneTimeCode({ format: SIX_DIGITS, ...(options.now && { now: options.now }), ...(options.newCode && { newCode: options.newCode }) });
  /** The owner's Slack name, once Slack told it. */
  let named: { readonly owner: string; readonly name: string } | undefined;
  /** Why the last claim sent to the bot was refused, until a claim starts, works, or the owner changes here. */
  let refused: { readonly reason: string; readonly at: string; readonly ended: boolean } | undefined;
  const now = options.now ?? Date.now;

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
    const lastRefusal: SlackOwnerDetails =
      refused === undefined ? {} : { claimRefusal: refused.reason, claimRefusedAt: refused.at, ...(refused.ended && { claimEnded: true }) };
    const fromEnv = options.env()[SLACK_OWNER_VARIABLE]?.trim();
    if (fromEnv && !isSlackUserId(fromEnv)) return { ownerProblem: ENV_OWNER_PROBLEM, ownerFromEnv: true, ...lastRefusal };
    const owner = currentOwner();
    if (owner === undefined) return lastRefusal;
    return { owner, ...(named?.owner === owner && { ownerName: named.name }), ...(setInEnv() && { ownerFromEnv: true }), ...lastRefusal };
  }

  /** Says why a claim was refused: in the factory's log and on the card, never the code or who sent it. */
  async function refuse(reason: string, ended: boolean): Promise<"refused"> {
    console.warn(`Slack claim refused: ${reason}`);
    refused = { reason, at: new Date(now()).toISOString(), ended };
    await use(currentOwner(), "owner-claim-refused");
    return "refused";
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
    if (reason !== "owner-claim-refused") refused = undefined;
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
        if (!isSlackUserId(owner)) return { ok: false, status: 400, error: NOT_A_SLACK_MEMBER_ID };
        try {
          await secrets.write(SLACK_OWNER_SECRET, owner);
        } catch (error) {
          return { ok: false, status: 500, error: `Couldn't save Slack's owner: ${errorText(error)}` };
        }
        claim.cancel();
        await use(owner, "owner-typed");
        return { ok: true };
      });
    },

    clear(): Promise<SlackOwnerAnswer> {
      return inTurn(async () => {
        const refusal = envRefusal();
        if (refusal !== undefined) return refusal;
        claim.cancel();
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
        claim.cancel();
        if (refused !== undefined) {
          refused = undefined;
          await use(currentOwner(), "changed");
        }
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
        return { ok: true, ...claim.start() };
      });
    },

    /** Cancels the claim in progress, if any. */
    cancelClaim(): Promise<SlackOwnerAnswer> {
      return inTurn(async () => {
        claim.cancel();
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
        if (setInEnv()) return refuse(CLAIM_REFUSALS.setInEnv, true);
        // Said where others read it, the code is used up all the same: whoever saw it could claim with it.
        if (!direct) {
          if (!claim.pending()) return refuse(CLAIM_REFUSALS.noClaim, true);
          claim.cancel();
          return refuse(CLAIM_REFUSALS.notDirect, true);
        }
        if (!isSlackUserId(userId)) return refuse(claim.pending() ? CLAIM_REFUSALS.notMember : CLAIM_REFUSALS.noClaim, !claim.pending());
        const attempt = claim.attempt(String(code));
        if (!attempt.ok) {
          if (attempt.why === "wrong") return refuse(CLAIM_REFUSALS.wrong(attempt.triesLeft), false);
          return refuse(attempt.why === "voided" ? CLAIM_REFUSALS.voided : attempt.why === "expired" ? CLAIM_REFUSALS.expired : CLAIM_REFUSALS.noClaim, true);
        }
        try {
          await secrets.write(SLACK_OWNER_SECRET, userId);
        } catch (error) {
          console.error(`Couldn't store Slack's claimed owner: ${errorText(error)}`);
          return refuse(CLAIM_REFUSALS.notSaved, true);
        }
        await use(userId, "owner-claimed");
        return "claimed";
      });
    },
  };
}

export type SlackOwner = ReturnType<typeof createSlackOwner>;
