import {
  isBrainFolder,
  isBrainPagePath,
  isLessonPage,
  lessonRows,
  readLessonPage,
  splitFrontMatter,
  targetRepoOfPage,
  type BrainStore,
  type SearchHit,
} from "@software-factory/foreman";
import { FileText, Folder, Search } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { Markdown, type LinkRenderer } from "@/components/markdown";
import { PageHeader } from "@/components/shell/page";
import { cn } from "@/lib/utils";
import { getBrainStore, getForeman } from "@/server/foreman";
import { brainHref, resolveBrainLink } from "./brain-links";
import { Eyebrow } from "@/components/eyebrow";
import { SandboxImagePanel } from "./sandbox-image-panel";

/** The Brain's sections: its index, its folders and the owner's preferences. */
const SECTIONS = [
  { label: "Index", href: "/brain", path: "index.md" },
  { label: "Decisions", href: "/brain/decisions", path: "decisions" },
  { label: "Target Repos", href: "/brain/repos", path: "repos" },
  { label: "Dossiers", href: "/brain/dossiers", path: "dossiers" },
  { label: "Lessons", href: "/brain/lessons", path: "lessons" },
  { label: "Preferences", href: "/brain/preferences.md", path: "preferences.md" },
] as const;

const SEARCH_LIMIT = 20;

interface PageLink {
  readonly path: string;
  readonly title: string;
}

/**
 * The Brain browser, read straight from the Brain store: the sections and the
 * open section's pages on the left, and on the right a page rendered as
 * Markdown, a folder (its index page, then every page under it), or search
 * results. Read-only: only the Foreman writes the Brain. A Target Repo's page
 * (`repos/<owner>/<name>.md`) also shows its sandbox image, with Rebuild, and
 * shows it even before the Brain has a page for a repo the factory has Orders on.
 */
export async function BrainView({ segments, query }: { segments: readonly string[]; query?: string | undefined }) {
  const brain = getBrainStore();
  const path = segments.map(decode).join("/");
  const searching = query !== undefined && query.trim() !== "";

  let pagePath: string;
  let pages: PageLink[] | undefined;
  if (path === "") {
    pagePath = "index.md";
  } else if (isBrainPagePath(path)) {
    pagePath = path;
  } else if (isBrainFolder(path)) {
    pagePath = `${path}/index.md`;
    pages = await pagesIn(brain, path);
  } else {
    notFound();
  }

  const page = searching ? undefined : await brain.read(pagePath);
  // Front matter is the Foreman's bookkeeping: a lesson's tags show as their own rows, never as raw lines.
  const content = page === undefined ? undefined : splitFrontMatter(page).body;
  const lesson = page !== undefined && isLessonPage(pagePath) ? readLessonPage(pagePath, page) : undefined;
  const targetRepo =
    searching || !isRepoPage(pagePath)
      ? undefined
      : targetRepoOfPage(pagePath, [content === undefined ? undefined : titleOf(content), ...getForeman().orders().map((order) => order.targetRepo)]);
  if (!searching && content === undefined && !pages?.length && targetRepo === undefined) notFound();
  const sandboxImage = targetRepo === undefined ? undefined : await getForeman().sandboxImage(targetRepo);
  const title = searching ? "Brain" : ((content && titleOf(content)) ?? targetRepo ?? path);
  const body = content === undefined ? "" : withoutTitle(content);

  const section = SECTIONS.find((candidate) => candidate.path === pagePath || pagePath.startsWith(`${candidate.path}/`));
  const sectionPages = searching || section === undefined || section.path.endsWith(".md") ? undefined : (pages && path === section.path ? pages : await pagesIn(brain, section.path));

  return (
    <main className="redesigned flex min-h-dvh min-w-0 flex-col">
      <PageHeader
        title={title}
        summary={searching ? "Search" : <span className="font-mono">{pagePath}</span>}
        actions={<SearchBox query={searching ? query : ""} />}
      />
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <nav aria-label="Brain" className="shrink-0 border-b border-border-subtle px-3 py-4 md:w-60 md:border-r md:border-b-0">
          <ul className="flex flex-col gap-0.5">
            {SECTIONS.map((candidate) => {
              const here = !searching && candidate.path === (path === "" ? "index.md" : path);
              return (
                <li key={candidate.href}>
                  <TreeLink href={candidate.href} current={here} icon={candidate.path.endsWith(".md") ? "page" : "folder"}>
                    {candidate.label}
                  </TreeLink>
                  {candidate === section && sectionPages && sectionPages.length > 0 && (
                    <ul className="mt-0.5 ml-[17px] flex flex-col gap-0.5 border-l border-border-subtle pl-2">
                      {sectionPages.map((page) => (
                        <li key={page.path}>
                          <TreeLink href={brainHref(page.path)} current={!searching && page.path === pagePath} icon="page">
                            {page.title}
                          </TreeLink>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
          <p className="mt-4 px-2.5 text-xs text-muted-foreground">Read-only: only the Foreman writes the Brain.</p>
        </nav>
        <div className="min-w-0 flex-1 px-4 py-6 md:px-gutter">
          <div className="flex max-w-[780px] flex-col gap-6">
            {searching ? (
              <SearchResults query={query} hits={await getForeman().search(query, { limit: SEARCH_LIMIT })} />
            ) : (
              <>
                {lesson && (
                  <dl data-testid="lesson-tags" className="m-0 flex flex-wrap gap-x-6 gap-y-1 text-sm">
                    {lessonRows(lesson).map((row) => (
                      <div key={row.label} className="flex gap-1.5">
                        <dt className="text-muted-foreground">{row.label}</dt>
                        <dd className="m-0 font-medium break-all">
                          {row.href === undefined ? (
                            row.value
                          ) : (
                            <a href={row.href} target="_blank" rel="noreferrer" className="text-link">
                              {row.value}
                            </a>
                          )}
                        </dd>
                      </div>
                    ))}
                  </dl>
                )}
                {sandboxImage && <SandboxImagePanel initial={sandboxImage} />}
                {body.trim() !== "" && (
                  <article aria-label={title} data-testid="brain-page">
                    <Markdown source={body} renderLink={linkFrom(pagePath)} />
                  </article>
                )}
                {pages && <PageList pages={pages} />}
              </>
            )}
          </div>
        </div>
      </div>
    </main>
  );
}

function SearchBox({ query }: { query: string }) {
  return (
    <form role="search" action="/brain" method="get" className="relative w-full sm:w-72">
      <Search aria-hidden className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
      <input
        type="search"
        name="q"
        defaultValue={query}
        aria-label="Search the Brain"
        placeholder="Search the Brain…"
        className="h-8 w-full rounded-lg border border-border bg-popover pr-3 pl-8 text-sm text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
      />
    </form>
  );
}

function TreeLink({ href, current, icon, children }: { href: string; current: boolean; icon: "page" | "folder"; children: ReactNode }) {
  const Icon = icon === "page" ? FileText : Folder;
  return (
    <Link
      href={href}
      aria-current={current ? "page" : undefined}
      className={cn(
        "flex min-h-[30px] items-center gap-2 rounded-lg px-2.5 py-1 text-sm text-sidebar-foreground no-underline hover:bg-accent hover:text-foreground",
        current && "bg-accent font-medium text-foreground",
      )}
    >
      <Icon aria-hidden className="size-3.5 shrink-0" strokeWidth={1.8} />
      <span className="min-w-0 truncate">{children}</span>
    </Link>
  );
}

function PageList({ pages }: { pages: readonly PageLink[] }) {
  return (
    <section aria-labelledby="brain-pages-heading" className="flex flex-col gap-2.5">
      <Eyebrow id="brain-pages-heading">
        Pages
      </Eyebrow>
      {pages.length === 0 ? (
        <p className="m-0 rounded-xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
          Nothing here yet. The Foreman adds pages as Orders go through the factory.
        </p>
      ) : (
        <ul aria-label="Pages" className="m-0 flex flex-col rounded-xl border border-border-subtle bg-card">
          {pages.map((page) => (
            <li key={page.path} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 border-b border-border-subtle px-4 py-2.5 last:border-0">
              <Link href={brainHref(page.path)} className="font-medium text-link">
                {page.title}
              </Link>
              <span className="font-mono text-xs text-muted-foreground">{page.path}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function SearchResults({ query, hits }: { query: string; hits: readonly SearchHit[] }) {
  return (
    <section aria-labelledby="brain-search-heading" className="flex flex-col gap-2.5">
      <h2 id="brain-search-heading" className="m-0 text-sm font-semibold">
        Results for “{query}”
      </h2>
      {hits.length === 0 ? (
        <p className="m-0 rounded-xl border border-dashed border-border px-4 py-6 text-center text-sm text-muted-foreground">
          Nothing in the Brain matches “{query}”. Try fewer words, or browse the sections.
        </p>
      ) : (
        <ol aria-label="Search results" className="m-0 flex flex-col rounded-xl border border-border-subtle bg-card">
          {hits.map((hit) => (
            <li key={`${hit.repo ?? ""}:${hit.path}`} className="flex flex-col gap-1 border-b border-border-subtle px-4 py-3 last:border-0">
              <span className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
                <HitLink hit={hit} />
                <span className="font-mono text-xs text-muted-foreground">{hit.repo ? `${hit.repo}: ${hit.path}` : hit.path}</span>
              </span>
              {hit.lines.length > 0 && (
                <span className="flex flex-col font-mono text-xs text-muted-foreground">
                  {hit.lines.map((line) => (
                    <span key={line.number} className="truncate">
                      <span aria-hidden className="mr-2 inline-block w-6 text-right opacity-70">
                        {line.number}
                      </span>
                      {line.text}
                    </span>
                  ))}
                </span>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function HitLink({ hit }: { hit: SearchHit }) {
  if (hit.source === "brain") {
    return (
      <Link href={brainHref(hit.path)} className="font-medium text-link">
        {hit.title}
      </Link>
    );
  }
  return hit.url ? (
    <a href={hit.url} target="_blank" rel="noreferrer" className="font-medium text-link">
      {hit.title}
    </a>
  ) : (
    <span className="font-medium">{hit.title}</span>
  );
}

/** Links on the page at `from`: other Brain pages open here, outside pages in a new tab, anything else stays words. */
function linkFrom(from: string): LinkRenderer {
  return (href, content) => {
    const target = resolveBrainLink(href, from);
    if (!target) return undefined;
    return target.external ? (
      <a href={target.url} target="_blank" rel="noreferrer" className="text-link underline underline-offset-2">
        {content}
      </a>
    ) : (
      <Link href={target.url} className="text-link underline underline-offset-2">
        {content}
      </Link>
    );
  };
}

/** Every page under a folder but its index, with its title. */
async function pagesIn(brain: BrainStore, folder: string): Promise<PageLink[]> {
  const index = `${folder}/index.md`;
  const listed = (await brain.list(folder)).filter((candidate) => candidate !== index);
  return Promise.all(
    listed.map(async (candidate) => ({ path: candidate, title: titleOf(splitFrontMatter((await brain.read(candidate)) ?? "").body) ?? candidate })),
  );
}

/** A Target Repo's page: `repos/<owner>/<name>.md`, or a Local repo's `repos/local/<path>.md`, not the folder's index. */
function isRepoPage(pagePath: string): boolean {
  return pagePath.startsWith("repos/") && pagePath.endsWith(".md") && !pagePath.endsWith("/index.md");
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
