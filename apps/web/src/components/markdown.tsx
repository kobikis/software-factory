import type { ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkBreaks from "remark-breaks";
import remarkGfm from "remark-gfm";
import { cn } from "@/lib/utils";

/**
 * Where a link leads, or undefined to show its words without a link. The
 * renderer never links anything this hasn't returned.
 */
export type LinkRenderer = (href: string, content: ReactNode) => ReactNode | undefined;

/**
 * Markdown (GitHub flavour, a line break inside a paragraph kept as a break),
 * rendered with the design system's type: for reading Brain pages. Raw HTML
 * stays text, and images are shown as their alt text.
 */
export function Markdown({ source, renderLink, className }: { source: string; renderLink: LinkRenderer; className?: string }) {
  return (
    <div className={cn("flex flex-col gap-3 text-base leading-[1.65] text-foreground", className)}>
      <ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]} components={components(renderLink)} urlTransform={(url) => url}>
        {source}
      </ReactMarkdown>
    </div>
  );
}

function components(renderLink: LinkRenderer): Components {
  return {
    h1: ({ children }) => <h1 className="m-0 mt-4 text-xl leading-snug font-semibold">{children}</h1>,
    h2: ({ children }) => <h2 className="m-0 mt-5 border-b border-border-subtle pb-1.5 text-lg leading-snug font-semibold first:mt-0">{children}</h2>,
    h3: ({ children }) => <h3 className="m-0 mt-3 text-base leading-snug font-semibold">{children}</h3>,
    h4: ({ children }) => <h4 className="m-0 mt-2 text-sm leading-snug font-semibold">{children}</h4>,
    h5: ({ children }) => <h5 className="m-0 mt-2 text-sm leading-snug font-semibold text-muted-foreground">{children}</h5>,
    h6: ({ children }) => <h6 className="m-0 mt-2 text-xs leading-snug font-semibold text-muted-foreground uppercase">{children}</h6>,
    p: ({ children }) => <p className="m-0">{children}</p>,
    ul: ({ children }) => <ul className="m-0 flex list-disc flex-col gap-1 pl-5 marker:text-muted-foreground">{children}</ul>,
    ol: ({ children, start }) => (
      <ol start={start === 1 ? undefined : start} className="m-0 flex list-decimal flex-col gap-1 pl-6 marker:text-muted-foreground">
        {children}
      </ol>
    ),
    li: ({ children }) => <li className="pl-1 [&>p]:mb-1.5">{children}</li>,
    blockquote: ({ children }) => <blockquote className="m-0 flex flex-col gap-2 border-l-2 border-border pl-3.5 text-muted-foreground">{children}</blockquote>,
    hr: () => <hr className="my-2 border-border-subtle" />,
    pre: ({ children }) => (
      <pre className="m-0 overflow-x-auto rounded-lg border border-border-subtle bg-sidebar px-3.5 py-3 font-mono text-xs leading-relaxed [&>code]:bg-transparent [&>code]:p-0 [&>code]:text-[inherit]">
        {children}
      </pre>
    ),
    code: ({ children }) => <code className="rounded-sm bg-muted px-1 py-px font-mono text-[0.85em]">{children}</code>,
    strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
    table: ({ children }) => (
      <div className="overflow-x-auto rounded-lg border border-border-subtle">
        <table className="w-full border-collapse text-sm">{children}</table>
      </div>
    ),
    thead: ({ children }) => <thead className="bg-card text-left text-muted-foreground">{children}</thead>,
    tr: ({ children }) => <tr className="border-b border-border-subtle last:border-0">{children}</tr>,
    th: ({ children, style }) => (
      <th scope="col" className="border-b border-border-subtle px-3 py-2 font-medium" style={style}>
        {children}
      </th>
    ),
    td: ({ children, style }) => (
      <td className="px-3 py-2" style={style}>
        {children}
      </td>
    ),
    a: ({ href, children }) => <>{(href !== undefined && renderLink(href, children)) ?? children}</>,
    img: ({ alt }) => <>{alt ?? ""}</>,
    // A task list's box (`- [ ]`, `- [x]`): read-only, and named, since it has no label of its own.
    input: ({ type, checked }) =>
      type === "checkbox" ? <input type="checkbox" disabled aria-label={checked ? "Done" : "Not done"} checked={checked === true} className="mr-1.5 align-middle" /> : null,
  };
}
