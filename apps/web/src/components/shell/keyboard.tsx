"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Eyebrow } from "@/components/eyebrow";
import { useShortcut, useShortcutKeys } from "@/hooks/use-shortcuts";
import { allShortcuts, goToShortcut, keyHints, SHORTCUTS } from "@/lib/shortcuts";
import { NAV_ITEMS, type NavItem } from "./nav-items";

/**
 * The app's keyboard, mounted once by the shell: the one keydown listener,
 * the G-then-letter jumps to each place, and the **?** overlay. Other
 * shortcuts are registered by what they do (N by the New Order dialog, ⌘K by
 * the command menu, the Inbox's keys by the Inbox, [ and ] by the panels they
 * collapse).
 */
export function Keyboard() {
  useShortcutKeys();
  return (
    <>
      {NAV_ITEMS.map((place) => (
        <GoTo key={place.href} place={place} />
      ))}
      <ShortcutsOverlay />
    </>
  );
}

function GoTo({ place }: { place: NavItem }) {
  const router = useRouter();
  useShortcut(goToShortcut(place), () => router.push(place.href));
  return null;
}

/** Every shortcut, whichever page is open. */
const GROUPS = allShortcuts(NAV_ITEMS);

/** **?**: every shortcut the app has, by scope (Everywhere, each page's, In a field), not only the open page's. */
function ShortcutsOverlay() {
  const [open, setOpen] = useState(false);
  useShortcut(SHORTCUTS.help, () => setOpen(true));
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto border-border bg-popover sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>Keyboard shortcuts</DialogTitle>
          <DialogDescription>While you type in a field, only ⌘K and the field&apos;s own keys work.</DialogDescription>
        </DialogHeader>
        {GROUPS.map((group) => (
          <section key={group.scope} aria-labelledby={`shortcuts-${group.scope}`} className="flex flex-col gap-1.5">
            <Eyebrow id={`shortcuts-${group.scope}`} as="h3">
              {group.title}
            </Eyebrow>
            <ul className="m-0 flex list-none flex-col p-0">
              {group.shortcuts.map((shortcut) => (
                <li
                  key={shortcut.keys.join(" ")}
                  className="flex items-center justify-between gap-4 border-b border-border-subtle py-1.5 text-sm last:border-b-0"
                >
                  <span>{shortcut.label}</span>
                  <span className="flex shrink-0 items-center gap-1">
                    {keyHints(shortcut.keys).map((key, index) => (
                      <kbd key={index} className="rounded-sm border border-input px-1.5 font-mono text-2xs text-muted-foreground">
                        {key}
                      </kbd>
                    ))}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </DialogContent>
    </Dialog>
  );
}
