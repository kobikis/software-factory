import { keyHints, SHORTCUTS } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";

const KEY = "rounded-sm border border-input px-1 py-px";

/**
 * "↵ to send · ⇧↵ or Ctrl ↵ new line": the keys of a text box that uses
 * `submitOnEnter`, shown under it. Give the box `aria-describedby={id}`, so a
 * screen reader says them too.
 */
export function SendKeysHint({ id, className }: { id: string; className?: string }) {
  return (
    <span id={id} className={cn("text-xs text-muted-foreground", className)}>
      <kbd className={KEY}>{keyHints(SHORTCUTS.chatSend.keys)}</kbd> to send · <kbd className={KEY}>⇧↵</kbd> or <kbd className={KEY}>Ctrl ↵</kbd> new line
    </span>
  );
}
