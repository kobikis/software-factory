import { Fragment, type ReactNode } from "react";
import { parseMarkdown, type Block, type Inline } from "@/lib/markdown";
import { cn } from "@/lib/utils";

/**
 * Where a link leads, or undefined to show its words without a link. The
 * renderer never links anything this hasn't returned.
 */
export type LinkRenderer = (href: string, content: ReactNode) => ReactNode | undefined;

/** Markdown, rendered with the design system's type: for reading Brain pages. Raw HTML stays text. */
export function Markdown({ source, renderLink, className }: { source: string; renderLink: LinkRenderer; className?: string }) {
  return <div className={cn("flex flex-col gap-3 text-base leading-[1.65] text-foreground", className)}>{blocks(parseMarkdown(source), renderLink)}</div>;
}

const HEADING_STYLES = {
  1: "mt-4 text-xl font-semibold",
  2: "mt-5 border-b border-border-subtle pb-1.5 text-lg font-semibold first:mt-0",
  3: "mt-3 text-base font-semibold",
  4: "mt-2 text-sm font-semibold",
  5: "mt-2 text-sm font-semibold text-muted-foreground",
  6: "mt-2 text-xs font-semibold text-muted-foreground uppercase",
} as const;

function blocks(content: readonly Block[], renderLink: LinkRenderer): ReactNode[] {
  return content.map((block, index) => {
    switch (block.type) {
      case "heading": {
        const Tag = `h${block.level}` as const;
        return (
          <Tag key={index} className={cn("m-0 leading-snug", HEADING_STYLES[block.level])}>
            {inlines(block.content, renderLink)}
          </Tag>
        );
      }
      case "paragraph":
        return (
          <p key={index} className="m-0">
            {inlines(block.content, renderLink)}
          </p>
        );
      case "list": {
        const items = block.items.map((item, itemIndex) => (
          <li key={itemIndex} className="pl-1">
            <div className="flex flex-col gap-1.5">{blocks(item, renderLink)}</div>
          </li>
        ));
        return block.ordered ? (
          <ol key={index} start={block.start === 1 ? undefined : block.start} className="m-0 flex list-decimal flex-col gap-1 pl-6 marker:text-muted-foreground">
            {items}
          </ol>
        ) : (
          <ul key={index} className="m-0 flex list-disc flex-col gap-1 pl-5 marker:text-muted-foreground">
            {items}
          </ul>
        );
      }
      case "code":
        return (
          <pre key={index} className="m-0 overflow-x-auto rounded-lg border border-border-subtle bg-sidebar px-3.5 py-3 font-mono text-xs leading-relaxed">
            <code>{block.text}</code>
          </pre>
        );
      case "quote":
        return (
          <blockquote key={index} className="m-0 flex flex-col gap-2 border-l-2 border-border pl-3.5 text-muted-foreground">
            {blocks(block.blocks, renderLink)}
          </blockquote>
        );
      case "rule":
        return <hr key={index} className="my-2 border-border-subtle" />;
      case "table":
        return (
          <div key={index} className="overflow-x-auto rounded-lg border border-border-subtle">
            <table className="w-full border-collapse text-sm">
              <thead className="bg-card text-left text-muted-foreground">
                <tr>
                  {block.head.map((cell, column) => (
                    <th key={column} scope="col" className="border-b border-border-subtle px-3 py-2 font-medium" style={{ textAlign: block.align[column] }}>
                      {inlines(cell, renderLink)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {block.rows.map((row, rowIndex) => (
                  <tr key={rowIndex} className="border-b border-border-subtle last:border-0">
                    {row.map((cell, column) => (
                      <td key={column} className="px-3 py-2" style={{ textAlign: block.align[column] }}>
                        {inlines(cell, renderLink)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
    }
  });
}

function inlines(content: readonly Inline[], renderLink: LinkRenderer): ReactNode[] {
  return content.map((node, index) => {
    switch (node.type) {
      case "text":
        return node.text;
      case "break":
        return <br key={index} />;
      case "code":
        return (
          <code key={index} className="rounded-sm bg-muted px-1 py-px font-mono text-[0.85em]">
            {node.text}
          </code>
        );
      case "em":
        return <em key={index}>{inlines(node.content, renderLink)}</em>;
      case "strong":
        return (
          <strong key={index} className="font-semibold">
            {inlines(node.content, renderLink)}
          </strong>
        );
      case "del":
        return <del key={index}>{inlines(node.content, renderLink)}</del>;
      case "link": {
        const words = inlines(node.content, renderLink);
        return <Fragment key={index}>{renderLink(node.href, words) ?? words}</Fragment>;
      }
    }
  });
}
