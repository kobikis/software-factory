import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { checkoutGithubRepo, git } from "./index.ts";

let base: string;

beforeAll(async () => {
  base = await mkdtemp(join(tmpdir(), "sf-checkout-origin-"));
});

afterAll(async () => {
  await rm(base, { recursive: true, force: true });
});

async function checkout(name: string, origin?: string): Promise<string> {
  const folder = join(base, name);
  await mkdir(join(folder, "apps/web"), { recursive: true });
  await git(folder, ["init", "--quiet", "--initial-branch=main"]);
  if (origin !== undefined) await git(folder, ["remote", "add", "origin", origin]);
  return folder;
}

describe("checkoutGithubRepo: the GitHub repo a folder is a checkout of", () => {
  it.each([
    ["https", "https://github.com/kobikis/software-factory.git"],
    ["https-no-suffix", "https://github.com/kobikis/software-factory"],
    ["ssh", "git@github.com:kobikis/software-factory.git"],
    ["ssh-url", "ssh://git@github.com/kobikis/software-factory.git"],
  ])("reads the origin in its %s form, from a folder inside the checkout too", async (name, origin) => {
    const folder = await checkout(name, origin);

    expect(checkoutGithubRepo(folder)).toBe("kobikis/software-factory");
    expect(checkoutGithubRepo(join(folder, "apps/web"))).toBe("kobikis/software-factory");
  });

  it("is none for another host, a folder as origin, no origin, and no checkout", async () => {
    expect(checkoutGithubRepo(await checkout("gitlab", "git@gitlab.com:kobikis/software-factory.git"))).toBeUndefined();
    expect(checkoutGithubRepo(await checkout("lookalike", "https://github.com.example.org/kobikis/software-factory.git"))).toBeUndefined();
    expect(checkoutGithubRepo(await checkout("path", join(base, "elsewhere")))).toBeUndefined();
    expect(checkoutGithubRepo(await checkout("none"))).toBeUndefined();
    await mkdir(join(base, "plain"));
    expect(checkoutGithubRepo(join(base, "plain"))).toBeUndefined();
    expect(checkoutGithubRepo(join(base, "never-there"))).toBeUndefined();
  });

  it("isn't misled by a GIT_DIR the factory was started with", async () => {
    const own = await checkout("own", "https://github.com/kobikis/software-factory");
    const other = await checkout("other", "https://github.com/kobikis/other");
    vi.stubEnv("GIT_DIR", join(other, ".git"));

    expect(checkoutGithubRepo(own)).toBe("kobikis/software-factory");
    vi.unstubAllEnvs();
  });
});
