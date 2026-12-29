import { describe, expect, it } from "vitest";
import { createFakePorts } from "./fakes/index.ts";
import { createForeman } from "./index.ts";
import { implementerPermissions, implementerPrompt, mayChange, REVIEWER_PERMISSIONS, ROLE_PERMISSIONS } from "./roles.ts";

describe("Role permission profiles", () => {
  it("keep a devops Implementer to infra paths", () => {
    const devops = implementerPermissions(["devops"]);

    expect(devops.readOnly).toBe(false);
    for (const path of [".github/workflows/ci.yml", "infra/main.tf", "Dockerfile", "docker/web.Dockerfile", "compose.yaml", "deploy/prod.yaml"]) {
      expect(mayChange(devops, path), path).toBe(true);
    }
    for (const path of ["src/app.ts", "apps/web/page.tsx", "packages/api/src/index.ts", "README.md", "package.json"]) {
      expect(mayChange(devops, path), path).toBe(false);
    }
  });

  it("let a devops Ticket that also carries an app Role change app source too", () => {
    expect(mayChange(implementerPermissions(["devops", "backend"]), "src/app.ts")).toBe(true);
  });

  it("let every other Implementer change anything", () => {
    for (const role of ["backend", "frontend", "data"] as const) {
      expect(ROLE_PERMISSIONS[role]).toEqual({ readOnly: false });
      expect(mayChange(implementerPermissions([role]), "src/app.ts")).toBe(true);
    }
  });

  it("keep Reviewers read-only", () => {
    expect(REVIEWER_PERMISSIONS.readOnly).toBe(true);
    expect(mayChange(REVIEWER_PERMISSIONS, "infra/main.tf")).toBe(false);
  });
});

describe("a Ticket's Implementer Run", () => {
  it("carries its Roles' editable paths: a devops-only Ticket's are infra paths, a mixed Ticket's are unrestricted", async () => {
    const ports = createFakePorts({ now: new Date("2026-12-04T10:00:00Z") });
    const foreman = createForeman(ports);
    await foreman.execute({ type: "StartOrder", request: "Ship it", targetRepo: "kobikis/example-app" });
    await ports.agentRunner.finish("run-1");
    await ports.agentRunner.finish("run-2", "# Ship it\n\nCI and a health check.");
    await foreman.execute({ type: "ResolveInboxItem", itemId: foreman.inbox()[0]!.id, decision: "approve", from: "ui" });
    const tickets = [
      { key: "T1", title: "CI pipeline", body: "Add CI.", roles: ["devops"], blockedBy: [] },
      { key: "T2", title: "Health check", body: "Add /health and its probe.", roles: ["devops", "backend"], blockedBy: [] },
    ];
    await ports.agentRunner.finish("run-3", "```json\n" + JSON.stringify(tickets) + "\n```");

    const request = (title: string) => ports.agentRunner.runs.find((run) => run.request.prompt.includes(title))!.request;
    expect(request("CI pipeline").editablePaths).toEqual(implementerPermissions(["devops"]).editablePaths);
    expect(request("Health check").editablePaths).toBeUndefined();
    expect(request("CI pipeline").readOnly).toBeUndefined();
  });

  it("is told to finish the rest and ask the owner once when its Ticket needs a GitHub write", () => {
    const ticket = { id: "7", title: "Copy the skill", body: "Copy it, then file two issues.", labels: [], blockedBy: [], state: "open" as const, url: "https://example.com/7" };
    const prompt = implementerPrompt(ticket, ["backend"]);

    expect(prompt).toContain("No agent of the factory can write to GitHub");
    expect(prompt).toContain("If the Ticket asks for new issues, hand them to the factory in an <issues> block");
    expect(prompt).toContain("do everything else first, then ask the owner once, with the exact commands to run");
  });
});
