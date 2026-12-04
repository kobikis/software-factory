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
