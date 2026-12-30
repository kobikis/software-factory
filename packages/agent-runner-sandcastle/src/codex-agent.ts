import { codex, type AgentProvider } from "@ai-hero/sandcastle";
import { redactCredentials } from "@software-factory/foreman";

/** The env variable Codex reads its placeholder from: the turn's gateway key, never OpenAI's. */
export const CODEX_KEY_VAR = "FACTORY_SECOND_VENDOR_KEY";

/**
 * Where Codex shortens its own conversation. OpenAI charges a request of more
 * than 272,000 input tokens at higher prices than the owner gave.
 */
const COMPACT_AT_TOKENS = 250_000;

/**
 * A Second-vendor Reviewer's agent (ADR-0024): one `codex exec`, reaching
 * OpenAI only at `baseUrl`, the sandbox gateway's route. Sandcastle runs it
 * without Codex's own sandbox: the container is its sandbox, as it is
 * Claude Code's. It searches no web, keeps no session, and reads the repo's
 * CLAUDE.md where there is no AGENTS.md. Subagents it may start are held to
 * the same model and budget by the gateway.
 */
export function secondVendorAgent(model: string, baseUrl: string): AgentProvider {
  return codex(model, {
    effort: "high",
    captureSessions: false,
    config: {
      model_provider: "factory",
      model_providers: {
        factory: {
          name: "The factory's sandbox gateway",
          base_url: baseUrl,
          env_key: CODEX_KEY_VAR,
          wire_api: "responses",
          supports_websockets: false,
          capabilities: { remote_compaction: "unsupported" },
        },
      },
      model_auto_compact_token_limit: COMPACT_AT_TOKENS,
      project_doc_fallback_filenames: ["CLAUDE.md"],
      web_search: "disabled",
      analytics: { enabled: false },
      check_for_update_on_startup: false,
      history: { persistence: "none" },
      // Both look things up outside at start, which the gateway refuses.
      features: { plugins: false, apps: false },
    },
    extraArgs: ["--ephemeral"],
  });
}

/** What one `codex exec --json` said, read from its lines. */
export class CodexTranscript {
  /** Its last words: the review. */
  finalText: string | undefined;
  /** Whether its turn ended by itself. */
  completed = false;
  #error: string | undefined;

  /** Reads one stdout line; anything that isn't one of Codex's events is ignored. */
  read(rawLine: string): void {
    const line = rawLine.trim();
    if (!line.startsWith("{")) return;
    let event: { type?: unknown; message?: unknown; error?: { message?: unknown }; item?: { type?: unknown; text?: unknown } };
    try {
      event = JSON.parse(line) as typeof event;
    } catch {
      return;
    }
    if (event.type === "item.completed" && event.item?.type === "agent_message" && typeof event.item.text === "string") this.finalText = event.item.text;
    if (event.type === "turn.completed") this.completed = true;
    if (event.type === "error" && typeof event.message === "string") this.#error = event.message;
    if (event.type === "turn.failed" && typeof event.error?.message === "string") this.#error = event.error.message;
  }

  /** Why it failed, in words fit for the Ticket: `fallback` when Codex said nothing. Never a key, or part of one. */
  failure(fallback: string): string {
    const said = this.#error;
    if (said === undefined) return redactCredentials(fallback).slice(0, MAX_REASON);
    const status = /unexpected status (\d{3})/.exec(said)?.[1];
    // OpenAI's own words for a refused key quote part of it.
    if (status === "401" || status === "403") {
      const refused = /refused this request to [\w.-]+: ([^.]+)\./.exec(said)?.[1];
      return refused !== undefined ? `the sandbox gateway refused Codex's request: ${refused}` : `OpenAI refused the API key (${status})`;
    }
    if (status === "429") return "OpenAI refused the request (429): its rate limit was reached, or the account has no credit left";
    return redactCredentials(said.replace(/, url: \S+?(?=[,)]|$)/g, "")).slice(0, MAX_REASON);
  }
}

const MAX_REASON = 300;
