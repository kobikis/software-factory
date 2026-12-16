import { randomUUID } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createForeman, type ConnectionSecretName, type ForemanEvent, type McpToolDefinition } from "./index.ts";
import { createFakePorts, type FakePorts } from "./fakes/index.ts";

// An MCP connection signed in with a header token (ADR-0017): the owner
// pastes a token and picks the header it goes in, `Authorization: Bearer …`
// by default or a header they name. The factory keeps the token in the
// Keychain (here, the fake connection-secrets store) under the connection's
// own secret name, hands it to the Assistant gateway with the connection
// set, and never puts it in an event, the Checkpoint or a card.

const PUBLIC = "93.184.215.14";
const SEARCH: McpToolDefinition = { name: "search_notes", description: "Search the owner's notes.", inputSchema: { type: "object" } };

/** A token made at run time, so no real one is ever in the source. */
function planted(): string {
  return ["mcp-token-", "PLANTED", randomUUID().replaceAll("-", "")].join("");
}

const SECRET = "mcp-notes-header-token" as ConnectionSecretName;

async function factory(setUp: (ports: FakePorts) => void = () => {}) {
  const ports = createFakePorts({ now: new Date("2026-12-10T10:00:00Z") });
  ports.hostResolver.names["mcp.notes.example"] = [PUBLIC];
  ports.hostResolver.names["mcp.other.example"] = [PUBLIC];
  ports.assistant.mcpTools.notes = { ok: true, tools: [SEARCH] };
  setUp(ports);
  const foreman = createForeman(ports);
  await foreman.ready();
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  const card = (name = "notes") => foreman.mcpConnections().find((connection) => connection.name === name);
  /** Everything the factory keeps or says outside the Keychain and the gateway. */
  const kept = async () => JSON.stringify([events, await ports.eventLog.read(), await ports.stateStore.load(), foreman.mcpConnections()]);
  return { ports, foreman, events, card, kept };
}

const ADD = { type: "AddMcpConnection", name: "notes", url: "https://mcp.notes.example/mcp", signIn: "header-token", from: "ui" } as const;

describe("adding a header-token MCP connection (ADR-0017)", () => {
  it("keeps the token in the Keychain, hands it to the gateway for Authorization: Bearer, and puts it in no event, Checkpoint or card", async () => {
    const token = planted();
    const { ports, foreman, card, kept } = await factory();

    expect(await foreman.execute({ ...ADD, token })).toEqual({ ok: true, name: "notes" });

    expect(await ports.connectionSecrets.read(SECRET)).toBe(token);
    // The gateway had the token before it was asked to list the tools.
    expect(ports.assistant.mcpSets[0]).toEqual([
      { name: "notes", url: ADD.url, signIn: "header-token", enabled: true, tools: [], credential: { kind: "header-token", token } },
    ]);
    expect(card()).toMatchObject({ signIn: "header-token", status: "connected", tools: [{ name: "search_notes", switch: "ask" }] });
    expect(card()!.header).toBeUndefined();
    expect(await kept()).not.toContain(token);
  });

  it("sends the token in a header the owner names, as it is", async () => {
    const token = planted();
    const { ports, foreman, card } = await factory();

    expect(await foreman.execute({ ...ADD, header: "X-Api-Key", token })).toEqual({ ok: true, name: "notes" });

    expect(ports.assistant.mcpConnections[0]!.credential).toEqual({ kind: "header-token", header: "X-Api-Key", token });
    expect(card()).toMatchObject({ signIn: "header-token", header: "X-Api-Key" });
  });

  it.each([
    ["no token", {}, "Paste the token the MCP server gave you."],
    ["a token on two lines", { token: "abc\ndef" }, "A connection secret must be one line of printable text."],
    ["a token with a space around it", { token: " abc" }, "A connection secret can't start or end with a space."],
    ["a header name with a space", { token: "abc", header: "X Api Key" }, "A header's name may hold only letters, digits and - (such as X-Api-Key), at most 64 characters."],
    ["a header the client sets itself", { token: "abc", header: "Mcp-Session-Id" }, "Mcp-Session-Id is a header the Assistant gateway sets itself; pick the header your MCP server reads its token from."],
    ["a header that frames the request", { token: "abc", header: "Content-Length" }, "Content-Length is a header the Assistant gateway sets itself; pick the header your MCP server reads its token from."],
  ])("refuses %s, saying why, and keeps nothing", async (_what, fields, error) => {
    const { ports, foreman } = await factory();

    expect(await foreman.execute({ ...ADD, ...fields })).toEqual({ ok: false, error });

    expect(foreman.mcpConnections()).toEqual([]);
    expect(await ports.connectionSecrets.read(SECRET)).toBeUndefined();
    expect(ports.assistant.mcpSets).toEqual([]);
  });

  it("refuses a token or header for a connection that signs in with none", async () => {
    const { foreman } = await factory();

    expect(await foreman.execute({ ...ADD, signIn: "none", token: "abc" })).toEqual({ ok: false, error: "Only a header-token connection takes a token and a header." });
    expect(await foreman.execute({ ...ADD, signIn: "none", header: "X-Api-Key" })).toEqual({ ok: false, error: "Only a header-token connection takes a token and a header." });
  });

  it("adds nothing when the Keychain won't keep the token", async () => {
    const { ports, foreman } = await factory((ports) => {
      ports.connectionSecrets.write = async () => {
        throw new Error("The Keychain is locked.");
      };
    });

    expect(await foreman.execute({ ...ADD, token: planted() })).toEqual({ ok: false, error: "The factory couldn't keep the token in the Keychain: The Keychain is locked." });
    expect(foreman.mcpConnections()).toEqual([]);
    expect(ports.assistant.mcpSets).toEqual([]);
  });

  it("shows a 401 as the server refusing the Assistant's credential, and the card needs attention", async () => {
    const { foreman, card } = await factory((ports) => {
      ports.assistant.mcpTools.notes = { ok: false, refusal: "server-refused", reason: "The MCP server refused the Assistant's credential." };
    });

    await foreman.execute({ ...ADD, token: planted() });

    expect(card()).toMatchObject({ status: "needs-attention", refusal: "server-refused", problem: "The MCP server refused the Assistant's credential." });
  });

  it("needs attention at once when a call finds the token refused, not only at the next listing", async () => {
    const { ports, foreman, events, card } = await factory();
    await foreman.execute({ ...ADD, token: planted() });
    expect(card()).toMatchObject({ status: "connected" });
    const listings = ports.assistant.mcpListings.length;

    ports.assistant.refuseMcpSignIn({ name: "notes", refusal: "server-refused", reason: "The MCP server refused the Assistant's credential." });

    await vi.waitFor(() => expect(card()).toMatchObject({ status: "needs-attention", refusal: "server-refused", problem: "The MCP server refused the Assistant's credential." }));
    expect(events.at(-1)).toMatchObject({ type: "McpConnectionChanged", change: "checked", connection: { name: "notes", status: "needs-attention" } });
    expect(ports.assistant.mcpListings).toHaveLength(listings);

    // The next listing that works clears it.
    await foreman.execute({ type: "CheckMcpConnection", name: "notes", from: "ui" });
    expect(card()).toMatchObject({ status: "connected" });
  });

  it("ignores a refused sign-in for a connection it doesn't hold, or one turned off", async () => {
    const { ports, foreman, card } = await factory();
    await foreman.execute({ ...ADD, token: planted() });
    await foreman.execute({ type: "SetMcpConnectionEnabled", name: "notes", enabled: false, from: "ui" });

    ports.assistant.refuseMcpSignIn({ name: "notes", refusal: "server-refused", reason: "The MCP server refused the Assistant's credential." });
    ports.assistant.refuseMcpSignIn({ name: "other", refusal: "server-refused", reason: "The MCP server refused the Assistant's credential." });
    await foreman.execute({ type: "CheckMcpConnection", name: "notes", from: "ui" });

    expect(card()).toMatchObject({ status: "off" });
    expect(card()!.problem).toBeUndefined();
    expect(foreman.mcpConnections()).toHaveLength(1);
  });
});

describe("replacing, moving and deleting a header token (ADR-0017)", () => {
  it("replaces the token from the card: the Keychain and the gateway get the new one, and the tools are listed again", async () => {
    const first = planted();
    const second = planted();
    const { ports, foreman, card, kept } = await factory((ports) => {
      ports.assistant.mcpTools.notes = { ok: false, refusal: "server-refused", reason: "The MCP server refused the Assistant's credential." };
    });
    await foreman.execute({ ...ADD, token: first });
    ports.assistant.mcpTools.notes = { ok: true, tools: [SEARCH] };

    expect(await foreman.execute({ type: "EditMcpConnection", name: "notes", token: second, from: "ui" })).toEqual({ ok: true, name: "notes" });

    expect(await ports.connectionSecrets.read(SECRET)).toBe(second);
    expect(ports.assistant.mcpConnections[0]!.credential).toEqual({ kind: "header-token", token: second });
    expect(ports.assistant.mcpListings).toEqual(["notes", "notes"]);
    expect(card()).toMatchObject({ status: "connected" });
    const text = await kept();
    expect(text).not.toContain(first);
    expect(text).not.toContain(second);
  });

  it("changes the header alone, keeping the token, and goes back to Authorization: Bearer for an empty header", async () => {
    const token = planted();
    const { ports, foreman, card } = await factory();
    await foreman.execute({ ...ADD, token });

    await foreman.execute({ type: "EditMcpConnection", name: "notes", header: "X-Api-Key", from: "ui" });
    expect(ports.assistant.mcpConnections[0]!.credential).toEqual({ kind: "header-token", header: "X-Api-Key", token });
    expect(card()!.header).toBe("X-Api-Key");

    await foreman.execute({ type: "EditMcpConnection", name: "notes", header: "", from: "ui" });
    expect(ports.assistant.mcpConnections[0]!.credential).toEqual({ kind: "header-token", token });
    expect(card()!.header).toBeUndefined();
  });

  it("moves the token to the new name when the connection is renamed", async () => {
    const token = planted();
    const { ports, foreman } = await factory();
    await foreman.execute({ ...ADD, token });

    await foreman.execute({ type: "EditMcpConnection", name: "notes", newName: "my-notes", from: "ui" });

    expect(await ports.connectionSecrets.read("mcp-my-notes-header-token" as ConnectionSecretName)).toBe(token);
    expect(await ports.connectionSecrets.read(SECRET)).toBeUndefined();
    expect(ports.assistant.mcpConnections[0]).toMatchObject({ name: "my-notes", credential: { kind: "header-token", token } });
  });

  it("wants the token again for a new URL, so a token never goes to a server it wasn't given for", async () => {
    const first = planted();
    const second = planted();
    const { ports, foreman } = await factory();
    await foreman.execute({ ...ADD, token: first });

    expect(await foreman.execute({ type: "EditMcpConnection", name: "notes", url: "https://mcp.other.example/mcp", from: "ui" })).toEqual({
      ok: false,
      error: "Paste the token for the new URL: a token goes only to the server it was given for.",
    });
    expect(await foreman.execute({ type: "EditMcpConnection", name: "notes", url: "https://mcp.other.example/mcp", token: second, from: "ui" })).toEqual({
      ok: true,
      name: "notes",
    });
    expect(ports.assistant.mcpConnections[0]).toMatchObject({ url: "https://mcp.other.example/mcp", credential: { kind: "header-token", token: second } });
  });

  it("switching a connection to sign in with none deletes its token; switching to a header token wants one", async () => {
    const token = planted();
    const { ports, foreman, card } = await factory();
    await foreman.execute({ ...ADD, token });

    expect(await foreman.execute({ type: "EditMcpConnection", name: "notes", signIn: "none", from: "ui" })).toEqual({ ok: true, name: "notes" });
    expect(await ports.connectionSecrets.read(SECRET)).toBeUndefined();
    expect(ports.assistant.mcpConnections[0]!.credential).toBeUndefined();
    expect(card()).toMatchObject({ signIn: "none" });

    expect(await foreman.execute({ type: "EditMcpConnection", name: "notes", signIn: "header-token", from: "ui" })).toEqual({
      ok: false,
      error: "Paste the token the MCP server gave you.",
    });
    expect(await foreman.execute({ type: "EditMcpConnection", name: "notes", signIn: "header-token", token, from: "ui" })).toEqual({ ok: true, name: "notes" });
    expect(await ports.connectionSecrets.read(SECRET)).toBe(token);
  });

  it("removing the connection deletes its token from the Keychain", async () => {
    const { ports, foreman } = await factory();
    await foreman.execute({ ...ADD, token: planted() });

    expect(await foreman.execute({ type: "RemoveMcpConnection", name: "notes", from: "ui" })).toEqual({ ok: true, name: "notes" });

    expect(await ports.connectionSecrets.read(SECRET)).toBeUndefined();
    expect(ports.assistant.mcpConnections).toEqual([]);
  });

  it("keeps the connection when the Keychain won't delete its token, saying why", async () => {
    const { ports, foreman } = await factory();
    await foreman.execute({ ...ADD, token: planted() });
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

describe("a header token across a restart (ADR-0017)", () => {
  it("is read back from the Keychain, never the Checkpoint, and the gateway gets it again", async () => {
    const token = planted();
    const { ports, foreman } = await factory();
    await foreman.execute({ ...ADD, header: "X-Api-Key", token });

    const restarted = createFakePorts({ now: new Date("2026-12-10T11:00:00Z") });
    restarted.stateStore.save(await ports.stateStore.load());
    await restarted.connectionSecrets.write(SECRET, token);
    const again = createForeman(restarted);
    await again.ready();

    expect(restarted.assistant.mcpConnections[0]!.credential).toEqual({ kind: "header-token", header: "X-Api-Key", token });
    expect(again.mcpConnections()[0]).toMatchObject({ status: "connected", header: "X-Api-Key" });
    expect(restarted.stateStore.text).not.toContain(token);
  });

  it("says the token is missing when the Keychain no longer has it", async () => {
    const { ports, foreman } = await factory();
    await foreman.execute({ ...ADD, token: planted() });

    const restarted = createFakePorts({ now: new Date("2026-12-10T11:00:00Z") });
    restarted.stateStore.save(await ports.stateStore.load());
    const again = createForeman(restarted);
    await again.ready();

    expect(restarted.assistant.mcpConnections[0]!.credential).toBeUndefined();
    expect(again.mcpConnections()[0]).toMatchObject({
      status: "needs-attention",
      problem: "The factory has no token for notes in the Keychain. Paste it again on its card.",
    });
  });
});
