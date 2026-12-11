import type { KeyboardEvent } from "react";

/**
 * Chat-style keys, as in Slack (SHORTCUTS.chatSend, the one field shortcut,
 * listed under "In a field"), for every text box in the app: ↵ sends the
 * form; ⇧↵, Ctrl+↵, ⌘↵ or ⌥↵ start a new line. It fires inside its own field,
 * where the app's shortcut registry never does, so each box handles it with
 * this; the form's validation still applies (requestSubmit). SendKeysHint
 * says so under the box. A browser adds a line itself only for ⇧↵,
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
