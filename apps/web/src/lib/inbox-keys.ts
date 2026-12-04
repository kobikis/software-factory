"use client";

import { useEffect, useRef } from "react";

/**
 * The Inbox's keys (spec #48): J/K move through the list, Enter goes to the
 * selected item's detail, A takes its approve-type decision, R opens its
 * reject comment box (never rejecting outright), and E goes to its answer
 * box. Keys never fire while the owner types in a field or a dialog is open. All of it is here,
 * so the shortcut registry (#53) can take it over whole.
 */
export type InboxKeyAction = "next" | "previous" | "openDetail" | "approve" | "reject" | "answer";

export const INBOX_KEYS: readonly { readonly key: string; readonly action: InboxKeyAction; readonly label: string }[] = [
  { key: "J", action: "next", label: "Next item" },
  { key: "K", action: "previous", label: "Previous item" },
  { key: "Enter", action: "openDetail", label: "Go to the item's detail" },
  { key: "A", action: "approve", label: "Approve (the item's approve-type decision)" },
  { key: "R", action: "reject", label: "Reject, with a comment" },
  { key: "E", action: "answer", label: "Answer" },
];

/** The parts of a keydown event the Inbox looks at. */
export interface KeyPress {
  readonly key: string;
  readonly target: { readonly tagName: string; readonly isContentEditable: boolean } | null;
  readonly metaKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
  readonly repeat?: boolean;
  /** Whether a dialog (New Order, the command menu, a sheet) is open: its keys are its own. */
  readonly dialogOpen?: boolean;
}

const FIELDS = new Set(["INPUT", "TEXTAREA", "SELECT"]);
/** Enter already presses these; the Inbox leaves it to them. */
const PRESSABLE = new Set(["BUTTON", "A", "SUMMARY"]);

/** What a key press asks the Inbox to do, or none: in a field, in a dialog, with a modifier, held down, or not an Inbox key. */
export function inboxKeyAction({ key, target, metaKey, ctrlKey, altKey, repeat, dialogOpen }: KeyPress): InboxKeyAction | undefined {
  if (metaKey || ctrlKey || altKey || repeat || dialogOpen) return undefined;
  if (target && (FIELDS.has(target.tagName) || target.isContentEditable)) return undefined;
  if (key === "Enter") return target && PRESSABLE.has(target.tagName) ? undefined : "openDetail";
  return INBOX_KEYS.find((entry) => entry.key !== "Enter" && entry.key === key.toUpperCase())?.action;
}

/** Calls `onAction` for each Inbox key pressed on the page while the component is mounted. */
export function useInboxKeys(onAction: (action: InboxKeyAction) => void): void {
  const latest = useRef(onAction);
  useEffect(() => {
    latest.current = onAction;
  });
  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (event.defaultPrevented) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      const action = inboxKeyAction({
        key: event.key,
        target,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        repeat: event.repeat,
        dialogOpen: document.querySelector("[role=dialog]") !== null,
      });
      if (action === undefined) return;
      event.preventDefault();
      latest.current(action);
    }
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, []);
}
