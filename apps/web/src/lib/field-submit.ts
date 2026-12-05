import type { KeyboardEvent } from "react";

/**
 * ⌘↵ (Ctrl+↵ off a Mac): sends the form being typed in (SHORTCUTS.fieldSubmit,
 * listed under "In a field"). The one field shortcut: it fires inside its own
 * field, where the app's shortcut registry never does, so each form handles it
 * with this, on the field or on the form itself.
 */
export function submitOnModEnter(event: KeyboardEvent<HTMLFormElement | HTMLTextAreaElement | HTMLInputElement>): void {
  if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
  event.preventDefault();
  const field = event.currentTarget;
  (field instanceof HTMLFormElement ? field : field.form)?.requestSubmit();
}

/**
 * Chat-style keys, as in Slack (SHORTCUTS.chatSend): ↵ sends the form; ⇧↵,
 * Ctrl+↵, ⌘↵ or ⌥↵ start a new line. A browser adds a line itself only for ⇧↵,
 * so the others insert one at the cursor. ↵ while an input method is still
 * composing (Japanese, Chinese, Korean…) confirms the composition instead of
 * sending.
 */
export function submitOnEnter(event: KeyboardEvent<HTMLTextAreaElement>): void {
  if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
  if (event.shiftKey) return;
  event.preventDefault();
  const field = event.currentTarget;
  if (event.ctrlKey || event.metaKey || event.altKey) {
    insertNewLine(field);
    return;
  }
  field.form?.requestSubmit();
}

/** Types a line break at the cursor, replacing any selection, as the browser would: React's onChange and undo both see it. */
function insertNewLine(field: HTMLTextAreaElement): void {
  // execCommand is deprecated but still the one way to edit a field that keeps the browser's undo history.
  if (typeof document.execCommand === "function" && document.execCommand("insertText", false, "\n")) return;
  field.setRangeText("\n", field.selectionStart, field.selectionEnd, "end");
  field.dispatchEvent(new Event("input", { bubbles: true }));
}
