import { applyCodingHours, NO_CODING_HOURS, type CodingHours } from "./coding-hours.ts";
import { applySecondVendorSettings, DEFAULT_SECOND_VENDOR_SETTINGS, type SecondVendorSettings, type SecondVendorSettingsChange } from "./second-vendor.ts";
import { ACTED_CHECKS, DEFAULT_SUPERVISOR_SETTINGS, type ActedCheck, type SupervisorSettings } from "./supervisor-policy.ts";

/**
 * The kinds of Run that get their own model. Every Ticket Role (backend,
 * frontend, …) runs its Implementer on the implementer model. The
 * supervisor model scores working Runs for the Supervisor.
 */
export const MODEL_ROLES = ["pm", "implementer", "reviewer", "verifier", "supervisor"] as const;

export type ModelRole = (typeof MODEL_ROLES)[number];

/**
 * How the factory runs its agents: pretend (canned agents, free, nothing
 * leaves the Mac) or real (Claude Code in Docker, which spends real money).
 * The server reads it at start, so a change takes effect after a restart.
 */
export const AGENT_MODES = ["pretend", "real"] as const;

export type AgentMode = (typeof AGENT_MODES)[number];

/** What the owner tunes on the Settings screen. Plain JSON, so it can cross the wire. */
export interface Settings {
  /** A Run stops when its estimated Cost reaches this many dollars. */
  readonly runBudgetUsd: number;
  /** The cap a new Order starts with, in estimated dollars. Each Order's cap can be changed on its own. */
  readonly orderCapUsd: number;
  /** New Runs pause when the month's estimated Cost reaches this many dollars. */
  readonly monthlyCeilingUsd: number;
  /** The most Ticket Runs working at once, across every Order. */
  readonly maxConcurrentRuns: number;
  /**
   * The most open Orders on one Target Repo, so Integration Branches don't
   * drift far apart. A further Order waits in Intake until one merges.
   */
  readonly maxOpenOrdersPerRepo: number;
  /** The model each kind of Run uses. */
  readonly models: Readonly<Record<ModelRole, string>>;
  /** When no new Run starts, so the owner's own work keeps its share of the plan. */
  readonly codingHours: CodingHours;
  /**
   * The owner paused new Runs (the command menu's Pause, or Slack): none starts,
   * whatever the Coding Hours, until they resume them. Runs already working finish.
   */
  readonly newRunsPaused: boolean;
  /** Whether the Supervisor watches working Runs, and when it acts. */
  readonly supervisor: SupervisorSettings;
  /** The Second-vendor Reviewer's model, its prices, and the Target Repos it may read (ADR-0024). Off for every repo by default. */
  readonly secondVendor: SecondVendorSettings;
  /**
   * How many recurrences make a Brain lesson a Diff check rule: once a
   * lesson's mistake came back this often, the Retro proposes a rule for the
   * Target Repo's Run Recipe instead of another repeat.
   */
  readonly promoteAfter: number;
  /**
   * Pretend or real agents, from the next start of the factory (the env file's FACTORY_AGENT_RUNNER wins).
   * The sandbox image is no Setting: the factory builds and picks it per Run (ADR-0018).
   */
  readonly agentMode: AgentMode;
}

/** Opus for the Roles that judge, Sonnet for the ones that build (spec: "model per Role"). */
export const DEFAULT_SETTINGS: Settings = {
  runBudgetUsd: 5,
  orderCapUsd: 20,
  monthlyCeilingUsd: 300,
  maxConcurrentRuns: 3,
  maxOpenOrdersPerRepo: 2,
  models: {
    pm: "claude-opus-5-5",
    implementer: "claude-sonnet-5-5",
    reviewer: "claude-sonnet-5-5",
    verifier: "claude-opus-5-5",
    // A cheap decision model: it only answers five yes/no questions as probabilities.
    supervisor: "claude-haiku-5-5",
  },
  // The Foreman on its own keeps none; the factory's server starts with weekdays 09:00–19:00 (`defaultCodingHours()`).
  codingHours: NO_CODING_HOURS,
  newRunsPaused: false,
  supervisor: DEFAULT_SUPERVISOR_SETTINGS,
  secondVendor: DEFAULT_SECOND_VENDOR_SETTINGS,
  promoteAfter: 3,
  agentMode: "pretend",
};

/** A change to some Settings. Models not named keep their current value. */
export type SettingsChange = Partial<Omit<Settings, "models" | "codingHours" | "supervisor" | "secondVendor">> & {
  readonly models?: Partial<Record<ModelRole, string>>;
  /** Fields not named keep their current value. */
  readonly codingHours?: Partial<CodingHours>;
  /** Fields and thresholds not named keep their current value. */
  readonly supervisor?: SupervisorSettingsChange;
  /** Fields not named keep their current value; a new model comes with its prices. */
  readonly secondVendor?: SecondVendorSettingsChange;
};

/** A change to the Supervisor's Settings. */
export interface SupervisorSettingsChange {
  readonly enabled?: boolean;
  readonly thresholds?: Partial<Record<ActedCheck, number>>;
  readonly graceMinutes?: number;
}

/**
 * Applies an untrusted change (it may come as JSON from a Surface) to the
 * Settings, or says what is wrong with it. Nothing changes unless all of it is valid.
 */
export function applySettings(current: Settings, change: unknown): { settings: Settings } | { error: string } {
  if (typeof change !== "object" || change === null) return { error: "Settings must be an object." };
  const {
    runBudgetUsd,
    orderCapUsd,
    monthlyCeilingUsd,
    maxConcurrentRuns,
    maxOpenOrdersPerRepo,
    models,
    codingHours,
    newRunsPaused,
    supervisor,
    secondVendor,
    promoteAfter,
    agentMode,
  } = change as Record<string, unknown>;
  if ("sandboxImage" in change) {
    return { error: "The sandbox image is no longer a Setting: the factory builds and picks it for each Run. To force one, set FACTORY_SANDBOX_IMAGE in the env file." };
  }
  for (const [name, value] of [
    ["The per-Run budget", runBudgetUsd],
    ["The default Order cap", orderCapUsd],
    ["The monthly ceiling", monthlyCeilingUsd],
  ] as const) {
    if (value !== undefined && !isPositiveAmount(value)) return { error: `${name} must be a positive dollar amount.` };
  }
  if (maxConcurrentRuns !== undefined && !(Number.isInteger(maxConcurrentRuns) && (maxConcurrentRuns as number) > 0)) {
    return { error: "The Run limit must be a positive whole number." };
  }
  if (maxOpenOrdersPerRepo !== undefined && !(Number.isInteger(maxOpenOrdersPerRepo) && (maxOpenOrdersPerRepo as number) > 0)) {
    return { error: "The open-Order limit per Target Repo must be a positive whole number." };
  }
  if (promoteAfter !== undefined && !(Number.isInteger(promoteAfter) && (promoteAfter as number) > 0)) {
    return { error: "The recurrences that make a lesson a Diff check rule must be a whole number of at least 1." };
  }
  if (newRunsPaused !== undefined && typeof newRunsPaused !== "boolean") return { error: "New Runs are either paused or not." };
  if (agentMode !== undefined && !(AGENT_MODES as readonly unknown[]).includes(agentMode)) return { error: "The agent mode is either pretend or real." };
  const nextModels: Record<ModelRole, string> = { ...current.models };
  if (models !== undefined) {
    if (typeof models !== "object" || models === null) return { error: "Models must map Roles to model ids." };
    for (const [role, model] of Object.entries(models)) {
      if (!(MODEL_ROLES as readonly string[]).includes(role)) {
        return { error: `There is no model setting for ${role}; the Roles are ${MODEL_ROLES.join(", ")}.` };
      }
      if (typeof model !== "string" || model.trim() === "") return { error: `The ${role} model needs a model id.` };
      nextModels[role as ModelRole] = model.trim();
    }
  }
  let nextCodingHours = current.codingHours;
  if (codingHours !== undefined) {
    const applied = applyCodingHours(current.codingHours, codingHours);
    if ("error" in applied) return { error: applied.error };
    nextCodingHours = applied.codingHours;
  }
  const nextSupervisor = applySupervisorSettings(current.supervisor, supervisor);
  if ("error" in nextSupervisor) return { error: nextSupervisor.error };
  const nextSecondVendor = applySecondVendorSettings(current.secondVendor, secondVendor);
  if ("error" in nextSecondVendor) return { error: nextSecondVendor.error };
  return {
    settings: {
      runBudgetUsd: (runBudgetUsd as number | undefined) ?? current.runBudgetUsd,
      orderCapUsd: (orderCapUsd as number | undefined) ?? current.orderCapUsd,
      monthlyCeilingUsd: (monthlyCeilingUsd as number | undefined) ?? current.monthlyCeilingUsd,
      maxConcurrentRuns: (maxConcurrentRuns as number | undefined) ?? current.maxConcurrentRuns,
      maxOpenOrdersPerRepo: (maxOpenOrdersPerRepo as number | undefined) ?? current.maxOpenOrdersPerRepo,
      models: nextModels,
      codingHours: nextCodingHours,
      newRunsPaused: (newRunsPaused as boolean | undefined) ?? current.newRunsPaused,
      supervisor: nextSupervisor.supervisor,
      secondVendor: nextSecondVendor.secondVendor,
      promoteAfter: (promoteAfter as number | undefined) ?? current.promoteAfter,
      agentMode: (agentMode as AgentMode | undefined) ?? current.agentMode,
    },
  };
}

/** The Supervisor's Settings after an untrusted change, or what is wrong with it. */
function applySupervisorSettings(current: SupervisorSettings, change: unknown): { supervisor: SupervisorSettings } | { error: string } {
  if (change === undefined) return { supervisor: current };
  if (typeof change !== "object" || change === null) return { error: "The Supervisor's Settings must be an object." };
  const { enabled, thresholds, graceMinutes } = change as Record<string, unknown>;
  if (enabled !== undefined && typeof enabled !== "boolean") return { error: "The Supervisor is either on or off." };
  if (graceMinutes !== undefined && !isPositiveAmount(graceMinutes)) {
    return { error: "The Supervisor's grace period must be a positive number of minutes." };
  }
  const nextThresholds: Record<ActedCheck, number> = { ...current.thresholds };
  if (thresholds !== undefined) {
    if (typeof thresholds !== "object" || thresholds === null) return { error: "The Supervisor's thresholds must map checks to probabilities." };
    for (const [check, value] of Object.entries(thresholds)) {
      if (!(ACTED_CHECKS as readonly string[]).includes(check)) {
        return { error: `There is no Supervisor threshold for ${check}; the checks are ${ACTED_CHECKS.join(", ")}.` };
      }
      if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > 1) {
        return { error: `The ${check} threshold must be a probability above 0 and at most 1.` };
      }
      nextThresholds[check as ActedCheck] = value;
    }
  }
  return {
    supervisor: {
      enabled: (enabled as boolean | undefined) ?? current.enabled,
      thresholds: nextThresholds,
      graceMinutes: (graceMinutes as number | undefined) ?? current.graceMinutes,
    },
  };
}

/**
 * Settings that are gone: the sandbox image (ADR-0018), and the Assistant's
 * morning digest, which moved with it to kobikis/qbot (spec #275).
 */
const RETIRED_SETTINGS: readonly string[] = ["sandboxImage", "morningDigest"];

/**
 * A saved change (or when each of its Settings changed) without the Settings
 * that are gone, so a checkpoint that saved one keeps the owner's other
 * Settings, and saves none of them again.
 */
export function withoutRetiredSettings<T extends object>(change: T): T {
  if (!RETIRED_SETTINGS.some((name) => name in change)) return change;
  return Object.fromEntries(Object.entries(change).filter(([name]) => !RETIRED_SETTINGS.includes(name))) as T;
}

/** One Settings change after another, as a single change: later fields win, models and Coding Hours merge field by field. */
export function mergeSettingsChanges(earlier: SettingsChange, later: SettingsChange): SettingsChange {
  const models = { ...earlier.models, ...later.models };
  const codingHours = { ...earlier.codingHours, ...later.codingHours };
  const thresholds = { ...earlier.supervisor?.thresholds, ...later.supervisor?.thresholds };
  const supervisor = {
    ...earlier.supervisor,
    ...later.supervisor,
    ...(Object.keys(thresholds).length > 0 && { thresholds }),
  };
  const secondVendor = { ...earlier.secondVendor, ...later.secondVendor };
  return {
    ...earlier,
    ...later,
    ...(Object.keys(secondVendor).length > 0 && { secondVendor }),
    ...(Object.keys(models).length > 0 && { models }),
    ...(Object.keys(codingHours).length > 0 && { codingHours }),
    ...(Object.keys(supervisor).length > 0 && { supervisor }),
  };
}

/**
 * Why `value` can't name a Docker image, if it can't (FACTORY_SANDBOX_IMAGE, or a tag before it is looked up): a name such as
 * `software-factory-sandbox`, `registry.example.com/team/sandbox:2` or one
 * with an `@sha256:` digest. Anything with spaces, or starting with a dash,
 * is refused, so it can never pass for an option.
 */
export function sandboxImageProblem(value: unknown): string | undefined {
  if (typeof value !== "string" || value.trim() === "") return "The sandbox image needs a Docker image name, such as software-factory-sandbox.";
  const name = value.trim();
  if (name.length > 255 || !/^[a-z0-9][a-z0-9._/:@-]*$/i.test(name)) {
    return "The sandbox image must be a Docker image name, such as software-factory-sandbox or registry.example.com/team/sandbox:2.";
  }
  return undefined;
}

export function isPositiveAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}
