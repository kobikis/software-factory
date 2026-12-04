"use client";

import type { InboxItem, OrderView } from "@software-factory/foreman";
import { inboxItemSubject, INBOX_KIND_LABELS, isDeliveredItem, orderAge } from "@software-factory/foreman/client";
import type { MouseEvent } from "react";
import { cn } from "@/lib/utils";
import { TONE_CLASSES } from "@/lib/tones";
import { kindStyle } from "./kind-style";
import { inboxItemHref } from "@/lib/inbox-href";

/**
 * The Inbox's left pane: one row per item with its kind's icon and colour,
 * the kind, the title, what it is about and how long it has waited. Each row
 * is a link to `?item=`, so it opens in a new tab too; a plain click selects
 * it in place.
 */
export function InboxList({
  label,
  items,
  orders,
  selectedId,
  now,
  onSelect,
}: {
  label: string;
  items: readonly InboxItem[];
  orders: readonly OrderView[];
  selectedId: string | undefined;
  now: Date;
  onSelect: (id: string) => void;
}) {
  return (
    <ul aria-label={label} className="m-0 flex list-none flex-col p-0">
      {items.map((item) => (
        <InboxRow
          key={item.id}
          item={item}
          subject={inboxItemSubject(item, orders)}
          age={orderAge(item.openedAt, now)}
          selected={item.id === selectedId}
          onSelect={onSelect}
        />
      ))}
    </ul>
  );
}

function InboxRow({
  item,
  subject,
  age,
  selected,
  onSelect,
}: {
  item: InboxItem;
  subject: string;
  age: string;
  selected: boolean;
  onSelect: (id: string) => void;
}) {
  const { icon: Icon, tone } = kindStyle(item);
  const colours = TONE_CLASSES[tone];

  function select(event: MouseEvent<HTMLAnchorElement>) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    onSelect(item.id);
  }

  return (
    <li className="border-b border-border-subtle">
      <a
        href={inboxItemHref(item.id)}
        onClick={select}
        aria-current={selected ? "true" : undefined}
        className={cn(
          "flex w-full items-start gap-3 px-5 py-3.5 text-inherit no-underline outline-offset-[-2px] hover:bg-accent/60",
          selected && "bg-accent shadow-[inset_2px_0_0_var(--primary)]",
        )}
      >
        <span className={cn("flex size-[30px] shrink-0 items-center justify-center rounded-lg", colours.tint)}>
          <Icon aria-hidden className={cn("size-[15px]", colours.text)} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-[3px] text-left">
          <span className="flex justify-between gap-2 text-xs text-muted-foreground">
            <span className={cn("font-medium", colours.text)}>
              {INBOX_KIND_LABELS[item.kind]}
              {isDeliveredItem(item) && " · Delivered branch"}
            </span>
            <time dateTime={item.openedAt} title={new Date(item.openedAt).toLocaleString()}>
              {age}
            </time>
          </span>
          <span className="truncate font-medium text-foreground">{item.title}</span>
          <span className="truncate text-xs text-muted-foreground">{subject}</span>
        </span>
      </a>
    </li>
  );
}
