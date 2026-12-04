"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { createShortcutRegistry, pageScope, type ShortcutDefinition, type ShortcutGroup } from "@/lib/shortcuts";

/** The app's one shortcut registry: every shortcut is registered here by what performs it. */
const registry = createShortcutRegistry();

const NONE: readonly ShortcutGroup[] = [];

/**
 * Registers the shortcut while the component is mounted, running the latest
 * `action` when its keys are pressed. Registering keys that clash with another
 * shortcut throws, so a clash shows up the moment it is written.
 */
export function useShortcut(definition: ShortcutDefinition, action: () => void): void {
  const latest = useRef(action);
  useEffect(() => {
    latest.current = action;
  });
  const { keys, scope, label } = definition;
  const keyList = keys.join(" ");
  useEffect(
    () =>
      registry.register({
        keys: keyList.split(" "),
        scope,
        label,
        action: () => latest.current(),
      }),
    [keyList, scope, label],
  );
}

/** The registered shortcuts by scope, for the **?** overlay; live as pages register and remove theirs. */
export function useRegisteredShortcuts(): readonly ShortcutGroup[] {
  return useSyncExternalStore(registry.subscribe, registry.byScope, () => NONE);
}

/** The one keydown listener: hands each key press to the registry, for the page the owner is on. Mounted once, by the app shell. */
export function useShortcutKeys(): void {
  const page = pageScope(usePathname());
  useEffect(() => {
    function keydown(event: KeyboardEvent) {
      const target = event.target instanceof HTMLElement ? event.target : null;
      const taken = registry.handle(
        {
          key: event.key,
          target,
          at: event.timeStamp,
          metaKey: event.metaKey,
          ctrlKey: event.ctrlKey,
          altKey: event.altKey,
          shiftKey: event.shiftKey,
          repeat: event.repeat,
          defaultPrevented: event.defaultPrevented,
          // A dialog on its way out (closing, still animating) no longer holds the keys.
          dialogOpen: document.querySelector("[role=dialog]:not([data-state=closed])") !== null,
        },
        page,
      );
      if (taken) event.preventDefault();
    }
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [page]);
}
