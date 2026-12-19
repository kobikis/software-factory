import { describe, expect, it } from "vitest";
import { draggedTo, keyedTo, PANELS, PANEL_SCRIPT, panelStorageKey, readPanelState, type PanelState } from "./panels";

const { sidebar, orderRail } = PANELS;
const open = (width: number): PanelState => ({ width, collapsed: false });

describe("a panel's saved state", () => {
  it("is the default width, expanded, when nothing usable is saved", () => {
    expect(readPanelState(sidebar, null)).toEqual(open(240));
    expect(readPanelState(sidebar, "not json")).toEqual(open(240));
    expect(readPanelState(sidebar, '{"width":"wide"}')).toEqual(open(240));
    expect(readPanelState(orderRail, null)).toEqual(open(320));
  });

  it("keeps a saved width within the panel's limits, and whether it was collapsed", () => {
    expect(readPanelState(sidebar, '{"width":300,"collapsed":true}')).toEqual({ width: 300, collapsed: true });
    expect(readPanelState(sidebar, '{"width":900}')).toEqual(open(360));
    expect(readPanelState(sidebar, '{"width":10}')).toEqual(open(200));
    expect(readPanelState(orderRail, '{"width":100}')).toEqual(open(240));
  });
});

describe("dragging a panel's edge", () => {
  it("widens the sidebar as its right edge moves right, within its limits", () => {
    expect(draggedTo(sidebar, open(240), 40)).toEqual(open(280));
    expect(draggedTo(sidebar, open(240), -100)).toEqual(open(200));
    expect(draggedTo(sidebar, open(240), 500)).toEqual(open(360));
  });

  it("widens a right panel as its left edge moves left", () => {
    expect(draggedTo(orderRail, open(320), -60)).toEqual(open(380));
    expect(draggedTo(orderRail, open(320), 60)).toEqual(open(260));
  });

  it("expands a collapsed panel once the edge is dragged out past its narrowest width", () => {
    const collapsed = { width: 300, collapsed: true };
    // The collapsed sidebar is 56px wide: dragging 100px out reaches 156px, short of 200px.
    expect(draggedTo(sidebar, collapsed, 100)).toEqual(collapsed);
    expect(draggedTo(sidebar, collapsed, 170)).toEqual(open(226));
  });
});

describe("the keyboard on a panel's handle", () => {
  it("moves the edge in steps with the arrows, to the limits with Home and End", () => {
    expect(keyedTo(sidebar, open(240), "ArrowRight")).toEqual(open(256));
    expect(keyedTo(sidebar, open(240), "ArrowLeft")).toEqual(open(224));
    expect(keyedTo(orderRail, open(320), "ArrowLeft")).toEqual(open(336));
    expect(keyedTo(sidebar, open(352), "ArrowRight")).toEqual(open(360));
    expect(keyedTo(sidebar, open(240), "Home")).toEqual(open(200));
    expect(keyedTo(sidebar, open(240), "End")).toEqual(open(360));
  });

  it("collapses and expands with Enter, keeping the width for later", () => {
    expect(keyedTo(sidebar, open(300), "Enter")).toEqual({ width: 300, collapsed: true });
    expect(keyedTo(sidebar, { width: 300, collapsed: true }, "Enter")).toEqual(open(300));
  });

  it("expands a collapsed panel when an arrow widens it, and leaves other keys alone", () => {
    expect(keyedTo(sidebar, { width: 300, collapsed: true }, "ArrowRight")).toEqual(open(300));
    expect(keyedTo(sidebar, { width: 300, collapsed: true }, "ArrowLeft")).toEqual({ width: 300, collapsed: true });
    expect(keyedTo(sidebar, open(300), "a")).toBeUndefined();
  });
});

/** Runs the head script against a page whose storage holds `saved`, and returns what it set on `<html>`. */
function runScript(saved: Record<string, string>) {
  const properties: Record<string, string> = {};
  const attributes: Record<string, string> = {};
  const documentElement = {
    style: { setProperty: (name: string, value: string) => (properties[name] = value) },
    setAttribute: (name: string, value: string) => (attributes[name] = value),
  };
  const localStorage = { getItem: (key: string) => saved[key] ?? null };
  new Function("document", "localStorage", PANEL_SCRIPT)({ documentElement }, localStorage);
  return { properties, attributes };
}

describe("the script that applies saved panels before the first paint", () => {
  it("sets each panel's width, saved or default, and marks the collapsed ones on <html>", () => {
    const { properties, attributes } = runScript({
      [panelStorageKey(sidebar)]: '{"width":900,"collapsed":true}',
      [panelStorageKey(orderRail)]: "garbage",
    });
    expect(properties["--panel-sidebar-width"]).toBe("360px");
    expect(properties["--panel-order-rail-width"]).toBe("320px");
    expect(Object.keys(properties).sort()).toEqual(["--panel-order-rail-width", "--panel-sidebar-width"]);
    expect(attributes).toEqual({ "data-panel-sidebar": "collapsed" });
  });

  it("falls back to the defaults when storage can't be read", () => {
    const properties: Record<string, string> = {};
    const documentElement = { style: { setProperty: (name: string, value: string) => (properties[name] = value) }, setAttribute: () => {} };
    const throwing = {
      getItem: () => {
        throw new Error("blocked");
      },
    };
    new Function("document", "localStorage", PANEL_SCRIPT)({ documentElement }, throwing);
    expect(properties["--panel-sidebar-width"]).toBe("240px");
  });
});
