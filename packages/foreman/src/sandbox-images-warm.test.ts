import { describe, expect, it, vi } from "vitest";
import { createForeman, type InboxItem } from "./index.ts";
import { CANNED_RUN_RECIPE, createFakePorts, FAKE_BASE_IMAGE, type FakePorts } from "./fakes/index.ts";

/**
 * Spec #175, change 6: a repo's image is built warm from its Run Recipe's
 * `## Warm` section, with only its `## Warm inputs` copied in.
 */
const REPO = "kobikis/turncall";
const DOCKERFILE = ["ARG FACTORY_BASE_IMAGE", "FROM ${FACTORY_BASE_IMAGE}", "USER root", "RUN apt-get update && apt-get install -y --no-install-recommends postgresql", "USER agent"].join("\n");
const WARM_RECIPE = [
  CANNED_RUN_RECIPE,
  "",
  "## Warm",
  "",
  "```sh",
  "uv sync --frozen",
  "```",
  "",
  "## Warm inputs",
  "",
  "- `uv.lock`",
  "- `migrations/`",
  "",
].join("\n");
const WARM_LOG = ["#9 [8/9] RUN --mount=type=bind,source=warm.sh,target=/tmp/factory-warm.sh cd /home/agent/warm && sh -e /tmp/factory-warm.sh", "#9 0.412 error: Failed to parse `uv.lock`", "#9 ERROR: process did not complete successfully: exit code: 2"].join("\n");

type BuildFailedItem = Extract<InboxItem, { kind: "SandboxBuildFailed" }>;

function fakeWorld(recipe = WARM_RECIPE): FakePorts {
  const ports = createFakePorts({ now: new Date("2026-12-12T10:00:00Z") });
  ports.repoHost.writeFile(REPO, ".sandcastle/Dockerfile", DOCKERFILE);
  ports.repoHost.writeFile(REPO, "docs/agents/run-recipe.md", recipe);
  ports.repoHost.writeFile(REPO, "uv.lock", "version = 1\n");
  ports.repoHost.writeFile(REPO, "migrations/0002_more.py", "ALTER TABLE calls;\n");
  ports.repoHost.writeFile(REPO, "migrations/0001_init.py", "CREATE TABLE calls ();\n");
  ports.repoHost.writeFile(REPO, "app/main.py", "print('hi')\n");
  return ports;
}

async function started(ports: FakePorts) {
  const foreman = createForeman(ports, { settings: { maxOpenOrdersPerRepo: 10 } });
  await foreman.ready();
  async function startOrder(request: string) {
    const result = await foreman.execute({ type: "StartOrder", request, targetRepo: REPO });
    if (!result.ok) throw new Error(result.error);
  }
  const images = () => ports.agentRunner.runs.map((run) => run.request.image);
  const buildItems = () => foreman.inbox().filter((item): item is BuildFailedItem => item.kind === "SandboxBuildFailed");
  return { foreman, startOrder, images, buildItems };
}

describe("a repo image built warm from the Run Recipe's Warm section", () => {
  it("builds with the Warm script and only the Warm inputs' files from the default branch, a folder as every file in it", async () => {
    const ports = fakeWorld();
    const { startOrder, images } = await started(ports);

    await startOrder("Adopt pipecat 1.18");

    await vi.waitFor(() => expect(images()).toHaveLength(1));
    expect(ports.sandboxImages.repoBuilds).toHaveLength(1);
    const [build] = ports.sandboxImages.repoBuilds;
    expect(build!.warm).toEqual({
      script: "uv sync --frozen",
      inputs: [
        { path: "migrations/0001_init.py", content: "CREATE TABLE calls ();\n" },
        { path: "migrations/0002_more.py", content: "ALTER TABLE calls;\n" },
        { path: "uv.lock", content: "version = 1\n" },
      ],
    });
    expect(images()).toEqual([build!.image]);
  });

  it("builds again when an input's content changes on the default branch, and not when another file does", async () => {
    const ports = fakeWorld();
    const { startOrder, images } = await started(ports);
    await startOrder("First");
    await vi.waitFor(() => expect(images()).toHaveLength(1));

    ports.repoHost.writeFile(REPO, "app/main.py", "print('changed')\n");
    await startOrder("Second");
    await vi.waitFor(() => expect(images()).toHaveLength(2));
    expect(ports.sandboxImages.repoBuilds).toHaveLength(1);

    ports.repoHost.writeFile(REPO, "migrations/0003_index.py", "CREATE INDEX;\n");
    await startOrder("Third");
    await vi.waitFor(() => expect(images()).toHaveLength(3));

    expect(ports.sandboxImages.repoBuilds).toHaveLength(2);
    expect(ports.sandboxImages.repoBuilds[1]!.warm!.inputs.map((input) => input.path)).toContain("migrations/0003_index.py");
    expect(images()[0]).toBe(images()[1]);
    expect(images()[2]).not.toBe(images()[1]);
  });

  it("builds exactly as before Warm existed for a Run Recipe without a Warm section", async () => {
    const ports = fakeWorld(CANNED_RUN_RECIPE);
    const { startOrder, images } = await started(ports);

    await startOrder("Adopt pipecat 1.18");

    await vi.waitFor(() => expect(images()).toHaveLength(1));
    const image = ports.sandboxImages.repoImage({ targetRepo: REPO, dockerfile: DOCKERFILE, baseImage: FAKE_BASE_IMAGE });
    expect(ports.sandboxImages.repoBuilds).toEqual([{ targetRepo: REPO, dockerfile: DOCKERFILE, baseImage: FAKE_BASE_IMAGE, image }]);
    expect(images()).toEqual([image]);
  });

  it("a failing Warm opens the repo's image-build item with Warm's output, and its Runs wait", async () => {
    const ports = fakeWorld();
    ports.sandboxImages.failNextRepo({ log: WARM_LOG });
    const { startOrder, images, buildItems } = await started(ports);

    await startOrder("Adopt pipecat 1.18");

    await vi.waitFor(() => expect(buildItems()).toHaveLength(1));
    expect(buildItems()[0]).toMatchObject({
      kind: "SandboxBuildFailed",
      title: "kobikis/turncall's Repo image failed to build. Its Runs wait until you retry or use the base image.",
      targetRepo: REPO,
      error: "docker build exited with code 1.",
      logTail: WARM_LOG,
    });
    expect(images()).toEqual([]);
  });
});
