import { describe, expect, it } from "vitest";
import { createForeman, type ForemanEvent, type InboxItem } from "./index.ts";
import { createFakePorts, InMemoryLocalRepos } from "./fakes/index.ts";

/** The owner's repos folder, as FACTORY_LOCAL_REPOS_ROOT would name it. */
const ROOT = "/Users/owner/PycharmProjects";

function factory(localRepos = new InMemoryLocalRepos({ root: ROOT, home: "/Users/owner" })) {
  const ports = { ...createFakePorts({ now: new Date("2026-12-04T10:00:00Z") }), localRepos };
  localRepos.add(`${ROOT}/turncall`, "kobikis/turncall");
  localRepos.add(`${ROOT}/offline`, "local/offline");
  const foreman = createForeman(ports);
  const events: ForemanEvent[] = [];
  foreman.subscribe((event) => events.push(event));
  return { ports, foreman, events };
}

describe("starting an Order from a local folder path", () => {
  it("starts it on the owner/name the folder's GitHub origin names, keeping the path it came from", async () => {
    const { foreman, events } = factory();

    const result = await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: "~/PycharmProjects/turncall/" });

    expect(result).toEqual({ ok: true, orderId: expect.any(String) });
    expect(events[0]).toMatchObject({
      type: "OrderCreated",
      order: { targetRepo: "kobikis/turncall", localPath: "~/PycharmProjects/turncall" },
    });
    expect(foreman.orders()[0]).toMatchObject({ targetRepo: "kobikis/turncall", localPath: "~/PycharmProjects/turncall" });
  });

  it("treats the resolved Order like any other on that repo: Onboarding is checked for owner/name", async () => {
    const { ports, foreman } = factory();
    ports.repoHost.setFiles("kobikis/turncall", []);

    await foreman.execute({ type: "StartOrder", request: "Add a dark mode toggle", targetRepo: `${ROOT}/turncall` });

    expect(foreman.orders()[0]).toMatchObject({ targetRepo: "kobikis/turncall", phase: "Onboarding" });
  });

  it("refuses the path with the resolver's reason, and starts nothing", async () => {
    const { foreman, events } = factory();

    const result = await foreman.execute({ type: "StartOrder", request: "Add a toggle", targetRepo: "~/.ssh" });

    expect(result).toEqual({ ok: false, error: expect.stringMatching(/outside FACTORY_LOCAL_REPOS_ROOT/) });
    expect(events).toEqual([]);
  });

  it("refuses every path, naming the setting, while FACTORY_LOCAL_REPOS_ROOT is unset", async () => {
    const { foreman } = factory(new InMemoryLocalRepos({ root: undefined, home: "/Users/owner" }));

    const result = await foreman.execute({ type: "StartOrder", request: "Add a toggle", targetRepo: "~/PycharmProjects/turncall" });

    expect(result).toEqual({ ok: false, error: expect.stringContaining("FACTORY_LOCAL_REPOS_ROOT") });
  });

  it("leaves owner/name input as it was: no path is kept", async () => {
    const { foreman } = factory();

    await foreman.execute({ type: "StartOrder", request: "Add a toggle", targetRepo: "kobikis/example-app" });

    expect(foreman.orders()[0]!.targetRepo).toBe("kobikis/example-app");
    expect(foreman.orders()[0]!.localPath).toBeUndefined();
  });

  it("refuses something that is neither owner/name nor a path, saying both are accepted", async () => {
    const { foreman } = factory();

    const result = await foreman.execute({ type: "StartOrder", request: "Add a toggle", targetRepo: "turncall" });

    expect(result).toEqual({ ok: false, error: "The Target Repo must look like owner/name, or be a folder path starting with / or ~." });
  });
});

describe("an Assistant Order suggestion with a local path", () => {
  async function suggested(targetRepo: string) {
    const { ports, foreman } = factory();
    const started = await foreman.execute({ type: "StartAssistantTask", text: "Anything to fix?", from: "ui" });
    if (!started.ok) throw new Error(started.error);
    await ports.assistant.suggestOrder(started.taskId, "s1", { request: "Fix the CSV export", targetRepo, reason: "An email." });
    const item = foreman.inbox().find((candidate): candidate is Extract<InboxItem, { kind: "OrderSuggestion" }> => candidate.kind === "OrderSuggestion")!;
    return { foreman, item };
  }

  it("keeps the path, and approving it starts the Order on what the path resolves to", async () => {
    const { foreman, item } = await suggested("~/PycharmProjects/turncall");
    expect(item.suggestion.targetRepo).toBe("~/PycharmProjects/turncall");

    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" });

    expect(result).toEqual({ ok: true, orderId: expect.any(String) });
    expect(foreman.orders()[0]).toMatchObject({ targetRepo: "kobikis/turncall", localPath: "~/PycharmProjects/turncall" });
  });

  it("gets the same checks and errors as the owner's own StartOrder", async () => {
    const { foreman, item } = await suggested("~/.ssh");

    const result = await foreman.execute({ type: "ResolveInboxItem", itemId: item.id, decision: "approve", from: "ui" });

    expect(result).toEqual({ ok: false, error: expect.stringMatching(/outside FACTORY_LOCAL_REPOS_ROOT/) });
    expect(foreman.orders()).toEqual([]);
  });
});

describe("previewing the Target Repo a typed input resolves to, before starting", () => {
  it("says what a path, a local/… name or owner/name resolves to, or why it is refused, as StartOrder would", async () => {
    const { foreman } = factory();

    expect(await foreman.previewTargetRepo("~/PycharmProjects/turncall/")).toEqual({
      ok: true,
      targetRepo: "kobikis/turncall",
      localPath: "~/PycharmProjects/turncall",
    });
    expect(await foreman.previewTargetRepo(`${ROOT}/offline`)).toEqual({ ok: true, targetRepo: "local/offline", localPath: `${ROOT}/offline` });
    expect(await foreman.previewTargetRepo("local/offline")).toEqual({ ok: true, targetRepo: "local/offline" });
    expect(await foreman.previewTargetRepo("kobikis/new-thing")).toEqual({ ok: true, targetRepo: "kobikis/new-thing" });
    expect(await foreman.previewTargetRepo("~/.ssh")).toEqual({ ok: false, error: expect.stringMatching(/outside FACTORY_LOCAL_REPOS_ROOT/) });
    expect(await foreman.previewTargetRepo("not a repo")).toEqual({ ok: false, error: expect.stringMatching(/must look like owner\/name/) });
  });

  it("changes nothing: no Order, no event, no clone refreshed and no repo created", async () => {
    const { ports, foreman, events } = factory();
    ports.repoHost.removeRepo("kobikis/missing");

    await foreman.previewTargetRepo("local/offline");
    await foreman.previewTargetRepo("kobikis/missing");

    expect(foreman.orders()).toEqual([]);
    expect(foreman.inbox()).toEqual([]);
    expect(events).toEqual([]);
    expect(ports.localRepos.refreshes).toEqual([]);
    expect(ports.repoHost.createdRepos).toEqual([]);
  });
});
