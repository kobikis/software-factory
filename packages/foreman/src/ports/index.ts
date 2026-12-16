import type { AgentRunner } from "./agent-runner.ts";
import type { AssistantPort } from "./assistant.ts";
import type { BrainStore } from "./brain-store.ts";
import type { ClaudeAccountCheck } from "./claude-account-check.ts";
import type { ConnectionSecrets } from "./connection-secrets.ts";
import type { Clock } from "./clock.ts";
import type { EventLog } from "./event-log.ts";
import type { EvidenceStore } from "./evidence-store.ts";
import type { HostResolver } from "./host-resolver.ts";
import type { LocalRepos } from "./local-repos.ts";
import type { OAuthHttp } from "./oauth-http.ts";
import type { RepoDocs } from "./repo-docs.ts";
import type { Repo } from "./repo.ts";
import type { RepoHost } from "./repo-host.ts";
import type { SandboxImages } from "./sandbox-images.ts";
import type { SecretStore } from "./secret-store.ts";
import type { SkillSource } from "./skill-source.ts";
import type { StateStore } from "./state-store.ts";
import type { SupervisorModel } from "./supervisor.ts";
import type { Tracker } from "./tracker.ts";

export type * from "./agent-runner.ts";
export type * from "./assistant.ts";
export type * from "./brain-store.ts";
export type * from "./claude-account-check.ts";
export type * from "./clock.ts";
export type * from "./event-log.ts";
export type * from "./evidence-store.ts";
export type * from "./host-resolver.ts";
export type * from "./local-repos.ts";
export type * from "./oauth-http.ts";
export type * from "./repo-docs.ts";
export type * from "./repo.ts";
export type * from "./repo-host.ts";
export type * from "./sandbox-images.ts";
export type * from "./secret-store.ts";
export type * from "./skill-source.ts";
export type * from "./connection-secrets.ts";
export type * from "./state-store.ts";
export type * from "./supervisor.ts";
export type * from "./tracker.ts";

/** Everything the Foreman talks to outside itself. Each has an in-memory fake. */
export interface ForemanPorts {
  readonly agentRunner: AgentRunner;
  /** The tracker for Target Repos `trackerFor` doesn't cover (all of them, with fakes). */
  readonly tracker: Tracker;
  /**
   * Each Target Repo's own tracker, e.g. its GitHub Issues: an Order's spec
   * and Tickets live there. Without it, every Order uses `tracker`.
   */
  readonly trackerFor?: (targetRepo: string) => Tracker;
  /** The Target Repo's branches: where the Foreman lands each Ticket Run's work. */
  readonly repo: Repo;
  readonly brainStore: BrainStore;
  readonly repoDocs: RepoDocs;
  readonly clock: Clock;
  readonly eventLog: EventLog;
  readonly repoHost: RepoHost;
  /** The owner's repo folders, for a Target Repo typed as a path. */
  readonly localRepos: LocalRepos;
  /** The Assistant, in its own process and trust zone (ADR-0004). */
  readonly assistant: AssistantPort;
  /** Where each Target Repo's Run Recipe secrets are held, by tier (ADR-0007). */
  readonly secretStore: SecretStore;
  /** The files Verifier Runs kept as evidence, which Surfaces show at the merge Gate. */
  readonly evidenceStore: EvidenceStore;
  /** The factory's checkpoint of what it can't rebuild from the tracker, the Brain and git (ADR-0009). */
  readonly stateStore: StateStore;
  /** The Supervisor's decision model, which scores working Ticket and Verifier Runs. */
  readonly supervisor: SupervisorModel;
  /** Where the owner's Skills are fetched from by link (GitHub), for the Skill Library. */
  readonly skillSource: SkillSource;
  /** Resolves names, so an MCP connection's URL is checked after DNS when the owner saves it. */
  readonly hostResolver: HostResolver;
  /**
   * The Keychain's connection secrets. The Foreman reads and writes only MCP
   * connections' own (`mcp-<connection>-<kind>`), to hand them to the
   * Assistant gateway; every other connection's are the web server's.
   */
  readonly connectionSecrets: ConnectionSecrets;
  /**
   * HTTPS for an MCP connection's OAuth sign-in: the metadata, the client
   * registration and the code exchange, never a call to the MCP server.
   */
  readonly oauthHttp: OAuthHttp;
  /** Checks the factory's Claude credential with Claude before Resume lifts a Claude account hold. */
  readonly claudeAccountCheck: ClaudeAccountCheck;
  /**
   * Builds and finds the sandbox images Runs work in (ADR-0018): the Base
   * image now, each Target Repo's own once the factory builds them.
   */
  readonly sandboxImages: SandboxImages;
}
