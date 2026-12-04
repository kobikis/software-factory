import { describe, expect, it } from "vitest";
import type { GhExec } from "./gh.ts";
import { GitHubRepoDocs } from "./index.ts";

/** A GitHub that answers only `gh api repos/<repo>/contents/<path>`, like the REST contents endpoint. */
function contentsApi(files: Record<string, string>, options: { failWith?: string } = {}): { gh: GhExec; calls: string[][] } {
  const calls: string[][] = [];
  const gh: GhExec = async (args) => {
    calls.push([...args]);
    if (options.failWith) return { code: 1, stdout: "", stderr: options.failWith };
    const match = /^repos\/kobikis\/example-app\/contents\/(.+)$/.exec(args[1] ?? "");
    if (args[0] !== "api" || !match) return { code: 1, stdout: "", stderr: `unexpected: gh ${args.join(" ")}` };
    const path = match[1]!;
    const html = (p: string) => `https://github.com/kobikis/example-app/blob/main/${p}`;
    if (path in files) {
      const body = { type: "file", path, html_url: html(path), encoding: "base64", content: Buffer.from(files[path]!).toString("base64") };
      return { code: 0, stdout: JSON.stringify(body), stderr: "" };
    }
    const children = Object.keys(files).filter((file) => file.startsWith(`${path}/`));
    if (children.length > 0) {
      const listing = [
        ...children.map((file) => ({ type: "file", name: file.split("/").at(-1), path: file, html_url: html(file) })),
        { type: "dir", name: "images", path: `${path}/images`, html_url: html(`${path}/images`) },
      ];
      return { code: 0, stdout: JSON.stringify(listing), stderr: "" };
    }
    return { code: 1, stdout: '{"message":"Not Found","status":"404"}', stderr: "gh: Not Found (HTTP 404)" };
  };
  return { gh, calls };
}

describe("GitHubRepoDocs reads a Target Repo's glossary and ADRs through gh", () => {
  it("returns GLOSSARY.md and every markdown ADR, with links to open them", async () => {
    const { gh } = contentsApi({
      "GLOSSARY.md": "# Glossary\n\n**Seat**: one paid user.\n",
      "docs/adr/0001-billing.md": "# Billing per Workspace\n",
      "docs/adr/README.txt": "not an ADR",
    });

    const docs = await new GitHubRepoDocs({ gh }).read("kobikis/example-app");

    expect(docs).toEqual([
      {
        path: "GLOSSARY.md",
        content: "# Glossary\n\n**Seat**: one paid user.\n",
        url: "https://github.com/kobikis/example-app/blob/main/GLOSSARY.md",
      },
      {
        path: "docs/adr/0001-billing.md",
        content: "# Billing per Workspace\n",
        url: "https://github.com/kobikis/example-app/blob/main/docs/adr/0001-billing.md",
      },
    ]);
  });

  it("leaves out a missing glossary or ADR folder", async () => {
    const { gh } = contentsApi({});

    expect(await new GitHubRepoDocs({ gh }).read("kobikis/example-app")).toEqual([]);
  });

  it("rejects when GitHub fails for another reason", async () => {
    const { gh } = contentsApi({}, { failWith: "gh: Bad credentials (HTTP 401)" });

    await expect(new GitHubRepoDocs({ gh }).read("kobikis/example-app")).rejects.toThrow(/Bad credentials/);
  });

  it("refuses anything that isn't owner/name", async () => {
    const { gh, calls } = contentsApi({});

    await expect(new GitHubRepoDocs({ gh }).read("kobikis/../secrets")).rejects.toThrow(/owner\/name/);
    expect(calls).toEqual([]);
  });
});

/**
 * Opt-in: reads this repo's own glossary and ADRs from real GitHub with your
 * `gh` auth. It only reads. `SF_GITHUB_REPO_DOCS=1 npx vitest run packages/tracker-github`
 */
describe.runIf(process.env.SF_GITHUB_REPO_DOCS === "1")("GitHubRepoDocs against real GitHub", () => {
  it("reads kobikis/software-factory's glossary and ADRs", { timeout: 60_000 }, async () => {
    const docs = await new GitHubRepoDocs().read("kobikis/software-factory");

    expect(docs.map((doc) => doc.path)).toContain("GLOSSARY.md");
    expect(docs.some((doc) => doc.path.startsWith("docs/adr/") && doc.content.startsWith("#"))).toBe(true);
  });
});
