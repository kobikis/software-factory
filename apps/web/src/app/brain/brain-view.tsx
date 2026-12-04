import { isBrainFolder, isBrainPagePath } from "@software-factory/foreman";
import Link from "next/link";
import { notFound } from "next/navigation";
import { posix } from "node:path";
import type { ReactNode } from "react";
import { getBrainStore } from "@/server/foreman";

const SECTIONS = [
  { label: "Index", href: "/brain" },
  { label: "Decisions", href: "/brain/decisions" },
  { label: "Target Repos", href: "/brain/repos" },
  { label: "Dossiers", href: "/brain/dossiers" },
  { label: "Lessons", href: "/brain/lessons" },
  { label: "Preferences", href: "/brain/preferences.md" },
] as const;

/**
 * One place in the Brain, read straight from the Brain store: a page, or a
 * folder (its index page, then every page under it). Read-only: only the
 * Foreman writes the Brain.
 */
export async function BrainView({ segments }: { segments: readonly string[] }) {
  const path = segments.map(decode).join("/");
  const brain = getBrainStore();

  let pagePath: string;
  let pages: { path: string; title: string }[] | undefined;
  if (path === "") {
    pagePath = "index.md";
  } else if (isBrainPagePath(path)) {
    pagePath = path;
  } else if (isBrainFolder(path)) {
    pagePath = `${path}/index.md`;
    const listed = (await brain.list(path)).filter((candidate) => candidate !== pagePath);
    pages = await Promise.all(
      listed.map(async (candidate) => ({ path: candidate, title: titleOf((await brain.read(candidate)) ?? "") ?? candidate })),
    );
  } else {
    notFound();
  }

  const content = await brain.read(pagePath);
  if (content === undefined && !pages?.length) notFound();
  const title = (content && titleOf(content)) ?? path;
  const body = content === undefined ? "" : withoutTitle(content);

  return (
    <article className="brain">
      <nav aria-label="Brain" className="brain-nav">
        {SECTIONS.map((section) => (
          <Link key={section.href} href={section.href}>
            {section.label}
          </Link>
        ))}
      </nav>
      <h1>{title}</h1>
      <p className="status">{pagePath}</p>
      {body.trim() !== "" && (
        <pre className="spec brain-page" data-testid="brain-page">
          {linkify(body, pagePath)}
        </pre>
      )}
      {pages && (
        <>
          <h2>Pages</h2>
          {pages.length === 0 ? (
            <p className="status">Nothing here yet.</p>
          ) : (
            <ul className="board" aria-label="Pages">
              {pages.map((page) => (
                <li key={page.path} className="order">
                  <Link href={brainHref(page.path)}>{page.title}</Link>
                  <span className="status">{page.path}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </article>
  );
}

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

function titleOf(content: string): string | undefined {
  return /^#\s+(.+?)\s*$/m.exec(content)?.[1];
}

/** The page without its first `# ` heading, which the view shows as the page's title. */
function withoutTitle(content: string): string {
  return content.replace(/^#\s+.+\n+/, "");
}

/** The browser URL for a Brain page: a folder's index opens the folder. */
function brainHref(path: string): string {
  if (path === "index.md") return "/brain";
  return `/brain/${path.endsWith("/index.md") ? path.slice(0, -"/index.md".length) : path}`;
}

const MARKDOWN_LINK = /\[([^\]\n]+)\]\(([^)\s]+)\)/g;
const EXTERNAL = /^(https?|mailto|memory):/i;

/** Shows the page's text as written, with its markdown links made clickable. */
function linkify(text: string, from: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(MARKDOWN_LINK)) {
    const [whole, label, target] = match as unknown as [string, string, string];
    const href = resolveLink(target, from);
    if (!href) continue;
    nodes.push(text.slice(last, match.index));
    nodes.push(
      href.external ? (
        <a key={match.index} href={href.url} target="_blank" rel="noreferrer">
          {label}
        </a>
      ) : (
        <Link key={match.index} href={href.url}>
          {label}
        </Link>
      ),
    );
    last = match.index + whole.length;
  }
  nodes.push(text.slice(last));
  return nodes;
}

/** Where a link on the Brain page `from` leads: another Brain page, an outside page, or nowhere. */
function resolveLink(target: string, from: string): { url: string; external: boolean } | undefined {
  if (EXTERNAL.test(target)) return { url: target, external: true };
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("/")) return undefined;
  const resolved = posix.normalize(posix.join(posix.dirname(from), target.replace(/#.*$/, "")));
  if (isBrainPagePath(resolved)) return { url: brainHref(resolved), external: false };
  if (resolved !== "." && isBrainFolder(resolved)) return { url: `/brain/${resolved.replace(/\/$/, "")}`, external: false };
  return undefined;
}
