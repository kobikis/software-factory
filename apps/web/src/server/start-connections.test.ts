import { createForeman, type ConnectionView, type ForemanEvent } from "@software-factory/foreman";
import { createFakePorts, InMemoryStateStore } from "@software-factory/foreman/fakes";
import { describe, expect, it } from "vitest";
import type { Env } from "./connection-changes";
import { createFactoryClaudeConnection } from "./factory-claude";
import { startFactory } from "./start-connections";

/** A made-up value of a token's shape, put together at run time so no token-shaped literal sits in the source. */
const made = (...parts: string[]) => parts.join("-");

/**
 * What the Assistant's connections kept in the Keychain before it moved to
 * kobikis/qbot (spec #275): the Owner deletes them by hand, so the factory
 * leaves them where they are. Built at run time.
 */
const ASSISTANT_LEFTOVERS = {
  "assistant-runtime": "agent-sdk",
  "assistant-claude-token": made("sk", "ant", "oat01", "saved", "PLANTED"),
  "assistant-model-id": "claude-opus-5-5",
  "github-assistant-token": made("made", "up", "github", "PLANTED"),
  "telegram-bot": made("made", "up", "telegram", "PLANTED"),
  "telegram-owner-user-id": "4242",
  "google-assistant-refresh": made("1//saved", "refresh", "PLANTED"),
  "google-assistant-grant": JSON.stringify({ account: "owner@example.com", scopes: [], grantedAt: "2026-12-04T09:00:00.000Z" }),
} as const;

/**
 * A factory starting as the server does: the env file, the connection
 * secrets as the Keychain kept them, and the connection env handed on. The
 * Keychain holds any name, as the real one does, so the Assistant's old
 * entries can sit in it though the factory can no longer name them.
 */
async function startWith(saved: Readonly<Record<string, string>>) {
  const keychain = new Map(Object.entries(saved));
  const read: string[] = [];
  const deleted: string[] = [];
  const secrets = { read: async (name: string) => keychain.get(name) };
  const watched = {
    read: async (name: string) => (read.push(name), keychain.get(name)),
    write: async (name: string, value: string) => void keychain.set(name, value),
    delete: async (name: string) => void (deleted.push(name), keychain.delete(name)),
  };
  const env: Env = { PATH: process.env.PATH ?? "" };
  let connectionEnv: Env = env;
  const events: ForemanEvent[] = [];
  const now = () => new Date("2026-12-04T10:00:00Z");

  const foreman = await startFactory({
    env,
    secrets: watched,
    setConnectionEnv: (next) => void (connectionEnv = next),
    foreman: () => {
      const built = createForeman(createFakePorts({ now: now() }), { reconcileEveryMs: 0 });
      built.subscribe((event) => events.push(event));
      return built;
    },
    attachSlack: async () => ({}),
    connectors: (built) => ({
      factoryClaude: createFactoryClaudeConnection({
        foreman: built,
        secrets: watched,
        env: () => env,
        setConnectionEnv: (next: Env) => void (connectionEnv = next),
        now,
        checkCredential: async () => ({ ok: true, message: "Claude took the API key." }),
        checks: new InMemoryStateStore(),
      }),
    }),
  });
  const card = <N extends ConnectionView["name"]>(name: N) =>
    foreman.connections().find((view) => view.name === name) as Extract<ConnectionView, { name: N }>;
  return { foreman, card, events, secrets, read, deleted, connectionEnv: () => connectionEnv };
}

describe("a factory starting with values saved from its cards", () => {
  it("records the state of the factory's own cards as the start: Claude for the factory and Slack, nothing of the Assistant's", async () => {
    const { events } = await startWith(ASSISTANT_LEFTOVERS);

    expect(events.flatMap((event) => (event.type === "ConnectionChanged" ? [`${event.connection.name}: ${event.reason}`] : []))).toEqual([
      "factory-claude: start",
      "slack: start",
    ]);
    expect(JSON.stringify(events)).not.toContain("PLANTED");
  });

  it("hands the factory's API key saved on Claude for the factory to the connection env, never an event", async () => {
    const key = made("sk", "ant", "api03", "PLANTED", "factory", String(Math.random()).slice(2));
    const { card, events, connectionEnv } = await startWith({ "factory-anthropic-api-key": key });

    expect(card("factory-claude")).toMatchObject({ state: "connected", details: { credential: "api-key" } });
    expect(connectionEnv().ANTHROPIC_API_KEY).toBe(key);
    expect(JSON.stringify(events)).not.toContain(key);
  });

  it("leaves the Assistant's old Keychain entries alone: none is read, deleted or handed on, and the Assistant hears of nothing", async () => {
    const { events, secrets, read, deleted, connectionEnv } = await startWith(ASSISTANT_LEFTOVERS);

    expect(read.filter((name) => name in ASSISTANT_LEFTOVERS)).toEqual([]);
    expect(deleted).toEqual([]);
    for (const [name, value] of Object.entries(ASSISTANT_LEFTOVERS)) expect(await secrets.read(name)).toBe(value);
    expect(JSON.stringify(connectionEnv())).not.toContain("PLANTED");
    expect(events.map((event) => event.type).filter((type) => type.startsWith("Assistant"))).toEqual([]);
  });

  it("with nothing saved, no card claims to be connected", async () => {
    const { card } = await startWith({});

    expect(card("factory-claude")).toMatchObject({ state: "not-connected" });
    expect(card("slack")).toMatchObject({ state: "not-connected" });
  });
});
