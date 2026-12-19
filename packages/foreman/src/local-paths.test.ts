import { describe, expect, it } from "vitest";
import { createForeman, type ForemanEvent } from "./index.ts";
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
