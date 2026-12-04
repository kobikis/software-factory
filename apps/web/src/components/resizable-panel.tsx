"use client";

import { PanelRightClose, PanelRightOpen, type LucideIcon } from "lucide-react";
import { useRef, useSyncExternalStore, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useShortcut } from "@/hooks/use-shortcuts";
import {
  collapsedAttribute,
  draggedTo,
  keyedTo,
  PANELS,
  panelStorageKey,
  readPanelState,
  widthProperty,
  writePanelState,
  type PanelSpec,
  type PanelState,
} from "@/lib/panels";
import { ariaKeyShortcuts, keyHints, type ShortcutDefinition } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";

/*
 * The live side of the resizable panels (ticket #56; the arithmetic is in
 * `@/lib/panels`): each panel's state, saved per panel in localStorage and
 * mirrored onto `<html>` (its width variable and collapsed attribute) for the
 * styles; the handle on its edge; the collapse and expand buttons; and
 * SidePanel, a right panel that collapses to a strip.
 */

const listeners = new Set<() => void>();
/** Where states go when localStorage can't be written (a private window): they last until the tab closes. */
const unsaved = new Map<string, string>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function savedRaw(panel: PanelSpec): string | null {
  const key = panelStorageKey(panel);
  try {
    return unsaved.get(key) ?? localStorage.getItem(key);
  } catch {
    return unsaved.get(key) ?? null;
  }
}

/** The panel's state now, outside React (for an action that runs later). */
function currentState(panel: PanelSpec): PanelState {
  return readPanelState(panel, savedRaw(panel));
}

/** Saves the state, puts it on `<html>` for the styles, and re-renders whatever shows the panel. */
export function setPanelState(panel: PanelSpec, state: PanelState): void {
  const key = panelStorageKey(panel);
  const raw = writePanelState(state);
  try {
    localStorage.setItem(key, raw);
    unsaved.delete(key);
  } catch {
    unsaved.set(key, raw);
  }
  const root = document.documentElement;
  root.style.setProperty(widthProperty(panel), `${state.width}px`);
  if (state.collapsed) root.setAttribute(collapsedAttribute(panel), "collapsed");
  else root.removeAttribute(collapsedAttribute(panel));
  for (const listener of listeners) listener();
}

/** Collapses an expanded panel or expands a collapsed one, at the width it had. */
export function togglePanel(panel: PanelSpec): void {
  const state = currentState(panel);
  setPanelState(panel, { ...state, collapsed: !state.collapsed });
}

/**
 * The panel's state. The server, and the first render in the browser, use
 * the default; the saved state follows straight after. What's on screen never
 * waits for it: the styles read `<html>`, which the head script set first.
 */
export function usePanel(panel: PanelSpec): PanelState {
  const raw = useSyncExternalStore(
    subscribe,
    () => savedRaw(panel),
    () => null,
  );
  return readPanelState(panel, raw);
}

/**
 * Registers the panel's collapse key (**[** for the sidebar, **]** for a right
 * panel). It does nothing below the panel's breakpoint, where the phone
 * layout has nothing to collapse.
 */
export function usePanelShortcut(panel: PanelSpec, shortcut: ShortcutDefinition): void {
  useShortcut(shortcut, () => {
    if (window.matchMedia(panel.media).matches) togglePanel(panel);
  });
}

/**
 * The handle on a panel's edge: a focusable vertical separator. Drag it with
 * the pointer (captured, so it follows outside the handle), double-click it
 * for the default width, ←/→ resize in steps, Home and End go to the limits,
 * and Enter collapses or expands. The caller places it on the edge and hides
 * it below the panel's breakpoint.
 */
export function ResizeHandle({ panel, controls, className }: { panel: PanelSpec; controls: string; className?: string }) {
  const state = usePanel(panel);
  const drag = useRef<{ x: number; start: PanelState } | null>(null);
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={`Resize the ${panel.name}`}
      aria-controls={controls}
      aria-valuemin={panel.minWidth}
      aria-valuemax={panel.maxWidth}
      aria-valuenow={state.width}
      aria-valuetext={state.collapsed ? `Collapsed; ${state.width} pixels when expanded` : `${state.width} pixels`}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        // No text selection while dragging.
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { x: event.clientX, start: currentState(panel) };
      }}
      onPointerMove={(event) => {
        if (!drag.current) return;
        const next = draggedTo(panel, drag.current.start, event.clientX - drag.current.x);
        const now = currentState(panel);
        if (next.width !== now.width || next.collapsed !== now.collapsed) setPanelState(panel, next);
      }}
      onPointerUp={() => (drag.current = null)}
      onLostPointerCapture={() => (drag.current = null)}
      onDoubleClick={() => setPanelState(panel, { width: panel.defaultWidth, collapsed: false })}
      onKeyDown={(event) => {
        if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
        const next = keyedTo(panel, state, event.key);
        if (!next) return;
        // Taken here, so the shortcut registry leaves it alone (Enter opens the selected Order on the Orders page).
        event.preventDefault();
        setPanelState(panel, next);
      }}
      className={cn(
        "group absolute inset-y-0 z-10 w-2 cursor-col-resize touch-none outline-none select-none",
        "after:absolute after:inset-y-0 after:left-1/2 after:w-px after:-translate-x-1/2 after:transition-colors",
        "hover:after:w-0.5 hover:after:bg-primary focus-visible:after:w-0.5 focus-visible:after:bg-ring",
        className,
      )}
    />
  );
}

/**
 * A button that collapses or expands a panel, with its key in a tooltip. Both
 * are drawn and the styles show the one that fits, so each one's name is
 * right before React has read the saved state.
 */
export function PanelToggle({
  panel,
  shortcut,
  collapse,
  controls,
  icon: Icon,
  className,
}: {
  panel: PanelSpec;
  shortcut: ShortcutDefinition;
  /** Collapses the panel (else expands it). */
  collapse: boolean;
  controls: string;
  icon: LucideIcon;
  className?: string;
}) {
  const label = `${collapse ? "Collapse" : "Expand"} the ${panel.name}`;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={label}
          aria-expanded={collapse}
          aria-controls={controls}
          aria-keyshortcuts={ariaKeyShortcuts(shortcut.keys)}
          onClick={() => setPanelState(panel, { ...currentState(panel), collapsed: collapse })}
          className={cn("text-muted-foreground hover:text-foreground", className)}
        >
          <Icon aria-hidden strokeWidth={1.8} />
        </Button>
      </TooltipTrigger>
      <TooltipContent side={panel.edge === "right" ? "right" : "left"} sideOffset={6} className="flex items-center gap-1.5">
        {label}
        {keyHints(shortcut.keys).map((key) => (
          <kbd key={key} className="rounded-sm border border-background/30 px-1 font-mono text-2xs">
            {key}
          </kbd>
        ))}
      </TooltipContent>
    </Tooltip>
  );
}

type SidePanelSpec = typeof PANELS.orderRail | typeof PANELS.assistantSide;

/**
 * Each right panel's classes, written out in full so Tailwind finds them:
 * its width (from the variable the head script and `setPanelState` set), and
 * what shows while it is expanded or collapsed (theme.css's variant per
 * panel). All from the `lg` breakpoint, where the panel sits beside the page.
 */
const SIDE_STYLES: Readonly<Record<SidePanelSpec["id"], { panel: string; expanded: string; collapsed: string }>> = {
  "order-rail": {
    panel: "lg:w-(--panel-order-rail-width) lg:max-w-none lg:flex-none order-rail-collapsed:w-10",
    expanded: "order-rail-collapsed:hidden",
    collapsed: "hidden order-rail-collapsed:flex",
  },
  "assistant-side": {
    panel: "lg:w-(--panel-assistant-side-width) assistant-side-collapsed:w-10",
    expanded: "assistant-side-collapsed:hidden",
    collapsed: "hidden assistant-side-collapsed:flex",
  },
};

/**
 * A right panel beside the page from the `lg` breakpoint: resized by the
 * handle on its left edge, collapsed by the button in its header or **]**,
 * and collapsed to a slim strip with an expand button and whatever `strip`
 * holds (the Order page's sign that the owner is needed). Narrower, it is
 * drawn as before, under the page, with no handle or buttons.
 */
export function SidePanel({
  panel,
  shortcut,
  label,
  strip,
  className,
  contentClassName,
  children,
}: {
  panel: SidePanelSpec;
  shortcut: ShortcutDefinition;
  /** The panel's accessible name: it is a complementary landmark. */
  label: string;
  strip?: ReactNode;
  /** For the panel itself: how it sits in the page's layout below `lg`. */
  className?: string;
  /** For the expanded panel's content, a column. */
  contentClassName?: string;
  children: ReactNode;
}) {
  usePanelShortcut(panel, shortcut);
  const styles = SIDE_STYLES[panel.id];
  const id = `panel-${panel.id}`;
  return (
    <aside id={id} aria-label={label} className={cn("relative", className, styles.panel)}>
      {/* In the middle of the 24px gap to the page's content. */}
      <ResizeHandle panel={panel} controls={id} className="-left-4 hidden lg:block" />
      <div className={cn("flex flex-col", contentClassName, styles.expanded)}>
        <div className="-mt-1.5 -mb-2 hidden justify-end lg:flex">
          <PanelToggle panel={panel} shortcut={shortcut} collapse controls={id} icon={PanelRightClose} />
        </div>
        {children}
      </div>
      <div className={cn("flex-col items-center gap-2", styles.collapsed)}>
        <PanelToggle panel={panel} shortcut={shortcut} collapse={false} controls={id} icon={PanelRightOpen} />
        {strip}
      </div>
    </aside>
  );
}
