import { describe, expect, it } from "vitest";
import { createFakePorts, type FakePorts } from "./fakes/index.ts";
import { createForeman, type ForemanEvent } from "./index.ts";

// A header-token MCP connection (ADR-0023): the token is kept only in the
// Keychain (here, the in-memory connection secrets) and in memory for the
// MCP client, which sends it on every request to the server. It never
// reaches the Checkpoint, an event or a card.

const PUBLIC = "93.184.215.14";
const HOST = "mcp.notes.example";
/** Made at run time, so no token is written in the source. */
const TOKEN = `tok-${"a1".repeat(12)}`;
const SECRET = "factory-mcp-notes-header-token";

const ADD = { type: "AddMcpConnection", name: "notes", url: `https://${HOST}/mcp`, signIn: "header-token", token: TOKEN, from: "ui" } as const;

async function factory(setUp: (ports: FakePorts) => void = () => {}) {
  const ports = createFakePorts({ now: new Date("2026-12-19T10:00:00Z") });
  ports.mcpTransport.names[HOST] = [PUBLIC];
  const server = ports.mcpTransport.server(HOST);
  server.requireHeader = { name: "authorization", value: `Bearer ${TOKEN}` };
  setUp(ports);
  const foreman = createForeman(ports, { reconcileEveryMs: 0 });
  await foreman.ready();
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const card = (name = "notes") => foreman.mcpConnections().find((connection) => connection.name === name);
  return { ports, foreman, events, card, server };
}

/** Everything the owner or a log could see: the events, the cards and the Checkpoint. */
async function everythingSeen(ports: FakePorts, foreman: { mcpConnections(): unknown }, events: readonly ForemanEvent[]): Promise<string> {
  return JSON.stringify([events, foreman.mcpConnections(), await ports.stateStore.load(), await ports.eventLog.read()]);
}

describe("adding a header-token MCP connection (ADR-0023)", () => {
  it("keeps the token in the Keychain, signs in with it as Authorization: Bearer, and puts it in no event, Checkpoint or card", async () => {
    const { ports, foreman, events, card, server } = await factory();

    expect(await foreman.execute(ADD)).toEqual({ ok: true, name: "notes" });

    expect(await ports.connectionSecrets.read(SECRET)).toBe(TOKEN);
    expect(server.seen.every((seen) => seen.authorized === true)).toBe(true);
    expect(card()).toMatchObject({ signIn: "header-token", status: "connected" });
    expect(card()).not.toHaveProperty("header");
    expect(await everythingSeen(ports, foreman, events)).not.toContain(TOKEN);
  });

  it("sends the token in a header the owner names, as it is", async () => {
    const { foreman, card, server } = await factory((ports) => {
      ports.mcpTransport.server(HOST).requireHeader = { name: "x-api-key", value: TOKEN };
    });

    await foreman.execute({ ...ADD, header: "X-Api-Key" });

    expect(card()).toMatchObject({ header: "X-Api-Key", status: "connected" });
    expect(server.seen.every((seen) => seen.authorized === true)).toBe(true);
  });

  it.each([
    ["no token", { token: "" }, "Paste the token the MCP server gave you."],
    ["a token on two lines", { token: "two\nlines" }, "A connection secret must be one line of printable text."],
    ["a header the client sets itself", { header: "Content-Type" }, "Content-Type is a header the factory's MCP client sets itself; pick the header your MCP server reads its token from."],
    ["a header with a space", { header: "X Api Key" }, "A header's name may hold only letters, digits and - (such as X-Api-Key), at most 64 characters."],
  ])("refuses %s, saying why, and keeps nothing", async (_what, change, error) => {
    const { ports, foreman } = await factory();

    expect(await foreman.execute({ ...ADD, ...change })).toEqual({ ok: false, error });

    expect(foreman.mcpConnections()).toEqual([]);
    expect(await ports.connectionSecrets.read(SECRET)).toBeUndefined();
  });

  it("refuses a token or header for a connection that signs in with none", async () => {
    const { foreman } = await factory();

    expect(await foreman.execute({ ...ADD, signIn: "none" })).toEqual({ ok: false, error: "Only a header-token connection takes a token and a header." });
  });

  it("adds nothing when the Keychain won't keep the token, and never says the token", async () => {
    const { foreman } = await factory((ports) => {
      ports.connectionSecrets.write = async () => {
        throw new Error("The Keychain is locked.");
      };
    });

    const result = await foreman.execute(ADD);

    expect(result).toEqual({ ok: false, error: "The factory couldn't keep the token in the Keychain: The Keychain is locked." });
    expect(foreman.mcpConnections()).toEqual([]);
  });

  it("shows a token the server refuses as needing attention", async () => {
    const { foreman, card } = await factory();

    await foreman.execute({ ...ADD, token: `${TOKEN}-old` });

    expect(card()).toMatchObject({ status: "needs-attention", refusal: "server-refused", problem: "The MCP server refused the factory's credential." });
  });
});

describe("replacing, moving and deleting a header token (ADR-0023)", () => {
  it("replaces the token from the card: the Keychain gets the new one, and the tools are listed again with it", async () => {
    const { ports, foreman, card, server, events } = await factory();
    await foreman.execute({ ...ADD, token: `${TOKEN}-old` });
    expect(card()!.status).toBe("needs-attention");

    await foreman.execute({ type: "EditMcpConnection", name: "notes", token: TOKEN, from: "ui" });

    expect(await ports.connectionSecrets.read(SECRET)).toBe(TOKEN);
    expect(server.listings).toBe(1);
    expect(card()).toMatchObject({ status: "connected" });
    expect(await everythingSeen(ports, foreman, events)).not.toContain(TOKEN);
  });

  it("moves the token to the new name when the connection is renamed", async () => {
    const { ports, foreman } = await factory();
    await foreman.execute(ADD);

    await foreman.execute({ type: "EditMcpConnection", name: "notes", newName: "team-notes", from: "ui" });

    expect(await ports.connectionSecrets.read("factory-mcp-team-notes-header-token")).toBe(TOKEN);
    expect(await ports.connectionSecrets.read(SECRET)).toBeUndefined();
  });

  it("wants the token again for a new URL, so a token never goes to a server it wasn't given for", async () => {
    const { foreman, card } = await factory((ports) => {
      ports.mcpTransport.names["mcp.other.example"] = [PUBLIC];
    });
    await foreman.execute(ADD);

    expect(await foreman.execute({ type: "EditMcpConnection", name: "notes", url: "https://mcp.other.example/mcp", from: "ui" })).toEqual({
      ok: false,
      error: "Paste the token for the new URL: a token goes only to the server it was given for.",
    });
    expect(card()!.url).toBe(`https://${HOST}/mcp`);
  });

  it("switching a connection to sign in with none deletes its token", async () => {
    const { ports, foreman, card } = await factory();
    await foreman.execute(ADD);

    await foreman.execute({ type: "EditMcpConnection", name: "notes", signIn: "none", from: "ui" });

    expect(card()!.signIn).toBe("none");
    expect(await ports.connectionSecrets.read(SECRET)).toBeUndefined();
  });

  it("removing the connection deletes its token from the Keychain", async () => {
    const { ports, foreman } = await factory();
    await foreman.execute(ADD);

    await foreman.execute({ type: "RemoveMcpConnection", name: "notes", from: "ui" });

    expect(await ports.connectionSecrets.read(SECRET)).toBeUndefined();
  });

  it("keeps the connection when the Keychain won't delete its token, saying why", async () => {
    const { ports, foreman } = await factory();
    await foreman.execute(ADD);
    ports.connectionSecrets.delete = async () => {
      throw new Error("The Keychain is locked.");
    };

    expect(await foreman.execute({ type: "RemoveMcpConnection", name: "notes", from: "ui" })).toEqual({
      ok: false,
      error: "The factory couldn't delete the connection's secrets from the Keychain: The Keychain is locked.",
    });
    expect(foreman.mcpConnections()).toHaveLength(1);
  });
});

describe("a header token across a restart (ADR-0023)", () => {
  it("is read back from the Keychain, never the Checkpoint, and signs in again", async () => {
    const { ports, foreman, server } = await factory();
    await foreman.execute(ADD);

    const restarted = createForeman(ports, { reconcileEveryMs: 0 });
    await restarted.ready();
    await restarted.execute({ type: "CheckMcpConnection", name: "notes", from: "ui" });

    expect(JSON.stringify(await ports.stateStore.load())).not.toContain(TOKEN);
    expect(restarted.mcpConnections()[0]).toMatchObject({ status: "connected" });
    expect(server.seen.every((seen) => seen.authorized === true)).toBe(true);
  });

  it("says the token is missing when the Keychain no longer has it", async () => {
    const { ports, foreman } = await factory();
    await foreman.execute(ADD);
    await ports.connectionSecrets.delete(SECRET);

    const restarted = createForeman(ports, { reconcileEveryMs: 0 });
    await restarted.ready();

    expect(restarted.mcpConnections()[0]).toMatchObject({
      status: "needs-attention",
      problem: "The factory has no token for notes in the Keychain. Paste it again on its card.",
    });
  });
});
