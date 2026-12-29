import { redactCredentials } from "./secret-shapes.ts";
import type { TicketView } from "./orders.ts";
import { DEFAULT_TICKET_RISK } from "./tickets.ts";

/**
 * The Second-vendor Reviewer (ADR-0024): one extra Reviewer on a high-risk
 * Ticket, whose model is another company's (OpenAI's Codex), only in the
 * Target Repos the owner allowed. It is added to the Role Reviewers and
 * Lenses, and never holds a Ticket back when it can't review.
 */
export const SECOND_VENDOR_ROLE = "second-vendor";

/** How many times one review round tries it before the round goes on without it. */
export const SECOND_VENDOR_TRIES = 2;

/** What a million tokens cost, in dollars, as the vendor's price list gives them. */
export interface TokenPrices {
  /** Input tokens read afresh. */
  readonly input: number;
  /** Input tokens the vendor had cached. */
  readonly cachedInput: number;
  /** Input tokens the vendor charges for writing to its cache; 0 for a model without that charge. */
  readonly cacheWrite: number;
  /** Output tokens, the reasoning ones included. */
  readonly output: number;
}

const PRICE_NAMES = {
  input: "input price",
  cachedInput: "cached input price",
  cacheWrite: "cache write price",
  output: "output price",
} as const satisfies Record<keyof TokenPrices, string>;

/** The owner's choices for the Second-vendor Reviewer. Its API key is a connection (`codex`), never a Setting. */
export interface SecondVendorSettings {
  /** The vendor's model id. Empty until the owner picks one: there is no default. */
  readonly model: string;
  /** What `model` costs: the vendor reports tokens, never dollars. */
  readonly prices: TokenPrices;
  /** The Target Repos (`owner/name`, or `local/…`) whose code the owner lets the vendor read. Empty: none. */
  readonly repos: readonly string[];
}

export const DEFAULT_SECOND_VENDOR_SETTINGS: SecondVendorSettings = { model: "", prices: { input: 0, cachedInput: 0, cacheWrite: 0, output: 0 }, repos: [] };

/** A change to them. A new `model` comes with its `prices`; `prices` and `repos` are replaced whole. */
export type SecondVendorSettingsChange = Partial<SecondVendorSettings>;

const REPO_NAME = /^[\w.-]+(\/[\w.-]+)+$/;

/** The settings after an untrusted change, or what is wrong with it. */
export function applySecondVendorSettings(current: SecondVendorSettings, change: unknown): { secondVendor: SecondVendorSettings } | { error: string } {
  if (change === undefined) return { secondVendor: current };
  if (typeof change !== "object" || change === null || Array.isArray(change)) return { error: "The Second-vendor Reviewer's Settings must be an object." };
  const { model, prices, repos } = change as Record<string, unknown>;
  if (model !== undefined && (typeof model !== "string" || !/^[\w.:/-]{0,100}$/.test(model.trim()))) return { error: "The Second-vendor Reviewer's model must be a model id, such as the vendor's price list names it." };
  const nextModel = (model as string | undefined)?.trim() ?? current.model;
  if (nextModel !== "" && nextModel !== current.model && prices === undefined) return { error: "A new model for the Second-vendor Reviewer needs its prices with it." };
  let nextPrices = current.prices;
  if (prices !== undefined) {
    if (typeof prices !== "object" || prices === null) return { error: "The Second-vendor Reviewer's prices must be dollars for a million tokens." };
    const given = prices as Record<string, unknown>;
    for (const [name, words] of Object.entries(PRICE_NAMES)) {
      const value = given[name];
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return { error: `The Second-vendor Reviewer's ${words} must be dollars for a million tokens, 0 or more.` };
    }
    nextPrices = { input: given.input as number, cachedInput: given.cachedInput as number, cacheWrite: given.cacheWrite as number, output: given.output as number };
  }
  let nextRepos = current.repos;
  if (repos !== undefined) {
    if (!Array.isArray(repos) || !repos.every((repo) => typeof repo === "string" && REPO_NAME.test(repo.trim()))) {
      return { error: "The Target Repos the second vendor may read must be named as owner/name." };
    }
    nextRepos = [...new Map((repos as string[]).map((repo) => [repo.trim().toLowerCase(), repo.trim()])).values()];
  }
  return { secondVendor: { model: nextModel, prices: nextPrices, repos: nextRepos } };
}

/** What a Second-vendor Reviewer's Run is started with, on top of a Reviewer's request. */
export interface SecondVendorRequest {
  readonly vendor: "codex";
  readonly model: string;
  readonly prices: TokenPrices;
}

/** The Second-vendor Reviewer of a round: how to start it, or why it can't review. */
export type SecondVendorPlan = { readonly request: SecondVendorRequest } | { readonly problem: string };

/**
 * Whether the Ticket gets a Second-vendor Reviewer: only a Ticket rated high
 * risk, in a Target Repo the owner allowed. Undefined: it gets none, which
 * nobody needs to hear. A `problem`: it should have had one, so the Ticket and
 * the merge Gate say why it didn't. `runnerProblem`: why the agent runner
 * can't start one now, if it can't (`AgentRunner.secondVendorProblem`).
 */
export function secondVendorPlan(ticket: Pick<TicketView, "risk" | "targetRepo">, settings: SecondVendorSettings, runnerProblem: string | undefined): SecondVendorPlan | undefined {
  if ((ticket.risk ?? DEFAULT_TICKET_RISK) !== "high" || !allowsSecondVendor(settings, ticket.targetRepo)) return undefined;
  if (runnerProblem !== undefined) return { problem: runnerProblem };
  if (settings.model === "") return { problem: "no model is chosen for it on Factory settings" };
  if (settings.prices.input <= 0 || settings.prices.output <= 0) return { problem: `the prices of ${settings.model} are missing on Factory settings, so its Cost couldn't be counted` };
  return { request: { vendor: "codex", model: settings.model, prices: settings.prices } };
}

/** Whether the owner lets the second vendor read this Target Repo. GitHub's names don't differ by case. */
export function allowsSecondVendor(settings: Pick<SecondVendorSettings, "repos">, targetRepo: string): boolean {
  return settings.repos.some((repo) => repo.toLowerCase() === targetRepo.toLowerCase());
}

/** What the last review round's Second-vendor Reviewer came to, kept on the Ticket. */
export type SecondVendorReview = { readonly state: "reviewing" } | { readonly state: "reviewed" } | { readonly state: "missed"; readonly reason: string };

/** The longest reason a Ticket is told. */
const REASON_LIMIT = 240;

/**
 * Why the second vendor didn't review, fit for a Ticket that anyone may read:
 * the first line of an error, without credentials (or what a company shows of
 * one, `sk-ab…yz`) and without folders of the owner's Mac.
 */
export function publicReason(why: string): string {
  const line = why.trim().split("\n", 1)[0]!;
  const plain = redactCredentials(line.replace(/\bsk-[\w*.…-]+/g, "[redacted]")).replace(/(?:\/(?:Users|home|private|var|tmp|opt|run)\b)[^\s'",;:)]*/g, "[a folder]");
  return plain.length <= REASON_LIMIT ? plain : `${plain.slice(0, REASON_LIMIT - 1)}…`;
}

/** Why the agent runner can't start one without a key, for the runners to say (`AgentRunner.secondVendorProblem`). */
export const NO_SECOND_VENDOR_KEY = "no OpenAI API key is connected on Factory settings";

/** What a Ticket says when the round went on without it: on its tracker Ticket, its card and the merge Gate. */
export function secondVendorMissedText(reason: string): string {
  return `The second vendor (Codex) didn't review this work: ${reason.trim().replace(/\.$/, "")}.`;
}
