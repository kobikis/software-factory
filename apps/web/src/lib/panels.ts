/**
 * The panels the owner can resize and collapse (ticket #56): the app sidebar
 * on the left, and a right panel on the Order page and the Assistant page.
 * Pure: the limits, the drag and keyboard arithmetic, how a saved state is
 * read, and the `<head>` script that applies the saved states before the
 * first paint. `@/components/resizable-panel` holds the live state and the
 * handle.
 *
 * A panel's width lives in the CSS variable `--panel-<id>-width` on `<html>`,
 * and a collapsed panel has `data-panel-<id>="collapsed"` there; the styles
 * read both (theme.css has a variant per panel), so the first paint is right
 * before React runs.
 */

export interface PanelSpec {
  readonly id: string;
  /** Which edge carries the handle: the sidebar's right edge, a right panel's left edge. */
  readonly edge: "right" | "left";
  readonly defaultWidth: number;
  readonly minWidth: number;
  readonly maxWidth: number;
  /** How wide it is collapsed: the sidebar's icon rail, a right panel's strip. */
  readonly collapsedWidth: number;
  /** What the handle and the toggle call it: "Resize the sidebar", "Collapse the sidebar". */
  readonly name: string;
  /**
   * The widths it resizes and collapses at (theme.css's variant for the panel
   * uses the same breakpoint). Narrower, the shell's phone layouts stay as
   * they are: the sidebar is a Sheet, the right panels stack under the page.
   */
  readonly media: string;
}

export interface PanelState {
  readonly width: number;
  readonly collapsed: boolean;
}

export const PANELS = {
  sidebar: { id: "sidebar", edge: "right", defaultWidth: 240, minWidth: 200, maxWidth: 360, collapsedWidth: 56, name: "sidebar", media: "(width >= 48rem)" },
  orderRail: { id: "order-rail", edge: "left", defaultWidth: 320, minWidth: 240, maxWidth: 480, collapsedWidth: 40, name: "side panel", media: "(width >= 64rem)" },
  assistantSide: { id: "assistant-side", edge: "left", defaultWidth: 320, minWidth: 240, maxWidth: 480, collapsedWidth: 40, name: "side panel", media: "(width >= 64rem)" },
} as const satisfies Record<string, PanelSpec>;

/** How far one arrow press moves a handle. */
export const KEY_STEP = 16;

export function panelStorageKey(panel: PanelSpec): string {
  return `sf-panel-${panel.id}`;
}

function clamped(panel: PanelSpec, width: number): number {
  return Math.min(panel.maxWidth, Math.max(panel.minWidth, Math.round(width)));
}

function defaultState(panel: PanelSpec): PanelState {
  return { width: panel.defaultWidth, collapsed: false };
}

/** The state saved in storage (`raw`, JSON), within the panel's limits; the default when nothing usable is saved. */
export function readPanelState(panel: PanelSpec, raw: string | null): PanelState {
  if (raw === null) return defaultState(panel);
  try {
    const saved: unknown = JSON.parse(raw);
    if (typeof saved !== "object" || saved === null) return defaultState(panel);
    const { width, collapsed } = saved as { width?: unknown; collapsed?: unknown };
    return {
      width: typeof width === "number" && Number.isFinite(width) ? clamped(panel, width) : panel.defaultWidth,
      collapsed: collapsed === true,
    };
  } catch {
    return defaultState(panel);
  }
}

export function writePanelState(state: PanelState): string {
  return JSON.stringify(state);
}

/** How much wider the panel gets when its handle moves `dx` pixels right. */
function growth(panel: PanelSpec, dx: number): number {
  return panel.edge === "right" ? dx : -dx;
}

/**
 * The state after dragging the handle `dx` pixels (right is positive) from
 * where it was at `start`. A collapsed panel stays collapsed until the edge
 * passes its narrowest width.
 */
export function draggedTo(panel: PanelSpec, start: PanelState, dx: number): PanelState {
  const from = start.collapsed ? panel.collapsedWidth : start.width;
  const raw = from + growth(panel, dx);
  if (start.collapsed && raw < panel.minWidth) return start;
  return { width: clamped(panel, raw), collapsed: false };
}

/**
 * The state after a key press on the focused handle (←/→ in steps, Home and
 * End to the limits, Enter to collapse or expand), or undefined for a key the
 * handle doesn't take.
 */
export function keyedTo(panel: PanelSpec, state: PanelState, key: string): PanelState | undefined {
  switch (key) {
    case "Enter":
      return { ...state, collapsed: !state.collapsed };
    case "ArrowLeft":
    case "ArrowRight": {
      const grows = growth(panel, key === "ArrowRight" ? 1 : -1) > 0;
      if (state.collapsed) return grows ? { ...state, collapsed: false } : state;
      return { width: clamped(panel, state.width + (grows ? KEY_STEP : -KEY_STEP)), collapsed: false };
    }
    case "Home":
      return { width: panel.minWidth, collapsed: false };
    case "End":
      return { width: panel.maxWidth, collapsed: false };
    default:
      return undefined;
  }
}

export function widthProperty(panel: PanelSpec): string {
  return `--panel-${panel.id}-width`;
}

export function collapsedAttribute(panel: PanelSpec): string {
  return `data-panel-${panel.id}`;
}

const SCRIPT_PANELS = Object.values(PANELS).map((panel) => ({
  key: panelStorageKey(panel),
  property: widthProperty(panel),
  attribute: collapsedAttribute(panel),
  min: panel.minWidth,
  max: panel.maxWidth,
  width: panel.defaultWidth,
}));

/**
 * Runs in `<head>` before the page paints: each panel's saved width (or its
 * default) and collapsed state go on `<html>`, so nothing jumps when React
 * takes over. Plain values only: the root layout (a server component) renders
 * it. Keep it in step with `readPanelState`; the tests run both.
 */
export const PANEL_SCRIPT = `(function(){var r=document.documentElement;${JSON.stringify(SCRIPT_PANELS)}.forEach(function(p){var w=p.width,c=false;try{var s=JSON.parse(localStorage.getItem(p.key)||"null");if(s&&typeof s==="object"){if(typeof s.width==="number"&&isFinite(s.width))w=Math.min(p.max,Math.max(p.min,Math.round(s.width)));c=s.collapsed===true}}catch(e){}r.style.setProperty(p.property,w+"px");if(c)r.setAttribute(p.attribute,"collapsed")})})();`;
