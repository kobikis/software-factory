import { describe, expect, it, vi } from "vitest";
import { allShortcuts, ariaKeyShortcuts, createShortcutRegistry, keyHints, pageScope, type KeyPress, type ShortcutScope } from "./shortcuts";

const BODY = { tagName: "BODY", isContentEditable: false };
let clock = 0;
/** A key press outside any field, a second after the last one unless `at` says otherwise. */
const press = (key: string, fields: Partial<KeyPress> = {}): KeyPress => ({
  key,
  target: BODY,
  at: (clock += 1000),
  ...fields,
});

function registryWith(...entries: { keys: string[]; scope?: ShortcutScope; label?: string }[]) {
  const registry = createShortcutRegistry();
  const actions = entries.map(({ keys, scope = "global", label = keys.join(" ") }) => {
    const action = vi.fn();
    registry.register({ keys, scope, label, action });
    return action;
  });
  return { registry, actions };
}

describe("the shortcut registry", () => {
  it("runs the action of a single key, in either case", () => {
    const { registry, actions } = registryWith({ keys: ["N"] });
    expect(registry.handle(press("n"), "orders")).toBe(true);
    expect(registry.handle(press("N"), "orders")).toBe(true);
    expect(actions[0]).toHaveBeenCalledTimes(2);
    expect(registry.handle(press("m"), "orders")).toBe(false);
  });

  it("runs a two-key sequence, G then a letter, but not the letter alone or after too long a pause", () => {
    const { registry, actions } = registryWith({ keys: ["G", "I"] }, { keys: ["G", "O"] });
    expect(registry.handle(press("g"), "orders")).toBe(true);
    expect(registry.handle(press("i"), "orders")).toBe(true);
    expect(actions[0]).toHaveBeenCalledTimes(1);

    expect(registry.handle(press("o"), "orders")).toBe(false);
    registry.handle(press("g", { at: 10_000 }), "orders");
    registry.handle(press("o", { at: 13_000 }), "orders");
    expect(actions[1]).not.toHaveBeenCalled();
  });

  it("starts afresh when the key after G finishes no sequence", () => {
    const { registry, actions } = registryWith({ keys: ["G", "I"] }, { keys: ["N"] });
    registry.handle(press("g"), "orders");
    expect(registry.handle(press("n"), "orders")).toBe(true);
    expect(actions[1]).toHaveBeenCalledTimes(1);
    expect(actions[0]).not.toHaveBeenCalled();
  });

  it("takes ⌘K and Ctrl+K as Mod+K, and a plain K as something else", () => {
    const { registry, actions } = registryWith({ keys: ["Mod+K"] }, { keys: ["K"], scope: "inbox" });
    registry.handle(press("k", { metaKey: true }), "inbox");
    registry.handle(press("k", { ctrlKey: true }), "inbox");
    expect(actions[0]).toHaveBeenCalledTimes(2);
    expect(actions[1]).not.toHaveBeenCalled();
    registry.handle(press("k"), "inbox");
    expect(actions[1]).toHaveBeenCalledTimes(1);
  });

  it("takes ? however Shift was used to type it", () => {
    const { registry, actions } = registryWith({ keys: ["?"] });
    expect(registry.handle(press("?", { shiftKey: true }), "orders")).toBe(true);
    expect(actions[0]).toHaveBeenCalled();
  });

  it("runs a page's shortcuts only on that page, and global ones everywhere", () => {
    const { registry, actions } = registryWith({ keys: ["A"], scope: "inbox" }, { keys: ["N"] });
    expect(registry.handle(press("a"), "orders")).toBe(false);
    expect(registry.handle(press("a"), "inbox")).toBe(true);
    expect(registry.handle(press("n"), "inbox")).toBe(true);
    expect(actions[0]).toHaveBeenCalledTimes(1);
    expect(actions[1]).toHaveBeenCalledTimes(1);
  });

  it("ignores every key while typing in a field, Ctrl+K too (it deletes to the end of the line on a Mac)", () => {
    const { registry, actions } = registryWith({ keys: ["N"] }, { keys: ["Mod+K"] }, { keys: ["G", "I"] }, { keys: ["?"] });
    for (const tagName of ["INPUT", "TEXTAREA", "SELECT"]) {
      const target = { tagName, isContentEditable: false };
      for (const key of ["n", "g", "i", "?"]) expect(registry.handle(press(key, { target }), "orders")).toBe(false);
      expect(registry.handle(press("k", { target, ctrlKey: true }), "orders")).toBe(false);
    }
    expect(registry.handle(press("n", { target: { tagName: "DIV", isContentEditable: true } }), "orders")).toBe(false);
    for (const action of actions) expect(action).not.toHaveBeenCalled();
  });

  it("opens the command menu with ⌘K even from a field, where Cmd+K types nothing", () => {
    const { registry, actions } = registryWith({ keys: ["Mod+K"] }, { keys: ["N"] });
    for (const target of [{ tagName: "TEXTAREA", isContentEditable: false }, { tagName: "DIV", isContentEditable: true }]) {
      expect(registry.handle(press("k", { target, metaKey: true }), "orders")).toBe(true);
    }
    expect(actions[0]).toHaveBeenCalledTimes(2);
    expect(registry.handle(press("n", { target: { tagName: "INPUT", isContentEditable: false }, metaKey: true }), "orders")).toBe(false);
  });

  it("ignores every key while a dialog is open: its keys are its own", () => {
    const { registry, actions } = registryWith({ keys: ["N"] }, { keys: ["Mod+K"] });
    expect(registry.handle(press("n", { dialogOpen: true }), "orders")).toBe(false);
    expect(registry.handle(press("k", { metaKey: true, dialogOpen: true }), "orders")).toBe(false);
    for (const action of actions) expect(action).not.toHaveBeenCalled();
  });

  it("ignores a letter held with Ctrl, Cmd or Alt, a repeat from holding it down, and a key something else handled", () => {
    const { registry, actions } = registryWith({ keys: ["N"] });
    for (const change of [{ metaKey: true }, { ctrlKey: true }, { altKey: true }, { repeat: true }, { defaultPrevented: true }]) {
      expect(registry.handle(press("n", change), "orders")).toBe(false);
    }
    expect(actions[0]).not.toHaveBeenCalled();
  });

  it("leaves Enter to the button or link that has focus, so it still presses it", () => {
    const { registry, actions } = registryWith({
      keys: ["Enter"],
      scope: "inbox",
    });
    for (const tagName of ["BUTTON", "A", "SUMMARY"]) {
      expect(registry.handle(press("Enter", { target: { tagName, isContentEditable: false } }), "inbox")).toBe(false);
    }
    expect(registry.handle(press("Enter"), "inbox")).toBe(true);
    expect(actions[0]).toHaveBeenCalledTimes(1);
  });

  it("refuses a second shortcut on the same keys in the same scope, or on keys a global shortcut has", () => {
    const { registry } = registryWith({ keys: ["N"], label: "New Order" }, { keys: ["A"], scope: "inbox", label: "Approve" });
    const entry = {
      scope: "global" as const,
      label: "Another",
      action: () => {},
    };
    expect(() => registry.register({ ...entry, keys: ["n"] })).toThrow('"N" is already "New Order".');
    expect(() => registry.register({ ...entry, keys: ["A"], scope: "inbox" })).toThrow('"A" is already "Approve" (Inbox).');
    expect(() => registry.register({ ...entry, keys: ["A"] })).toThrow('"A" is already "Approve" (Inbox).');
    expect(() => registry.register({ ...entry, keys: ["N"], scope: "inbox" })).toThrow('"N" is already "New Order".');
  });

  it("refuses a key that starts another shortcut's sequence, or a sequence that starts with another shortcut's key", () => {
    const { registry } = registryWith({ keys: ["G", "I"], label: "Go to Inbox" }, { keys: ["E"], scope: "inbox", label: "Answer" });
    const entry = {
      scope: "inbox" as const,
      label: "Another",
      action: () => {},
    };
    expect(() => registry.register({ ...entry, keys: ["G"] })).toThrow('"G" is already "Go to Inbox".');
    expect(() => registry.register({ ...entry, keys: ["E", "X"] })).toThrow('"E X" is already "Answer" (Inbox).');
  });

  it("lets two pages use the same keys, since only one page is open", () => {
    const { registry } = registryWith({ keys: ["J"], scope: "inbox" });
    expect(() =>
      registry.register({
        keys: ["J"],
        scope: "orders",
        label: "Next Order",
        action: () => {},
      }),
    ).not.toThrow();
  });

  it("forgets a shortcut once it is unregistered", () => {
    const registry = createShortcutRegistry();
    const action = vi.fn();
    const unregister = registry.register({ keys: ["A"], scope: "inbox", label: "Approve", action });
    unregister();
    expect(registry.handle(press("a"), "inbox")).toBe(false);
    expect(action).not.toHaveBeenCalled();
  });
});

describe("every shortcut, for the ? overlay", () => {
  const places = [
    { label: "Inbox", goKey: "i" },
    { label: "Orders", goKey: "o" },
  ];

  it("lists every shortcut the app has by scope, whichever page is open: everywhere, the Orders, the Inbox, an Order, the Assistant, then in a field", () => {
    const groups = allShortcuts(places);
    expect(groups.map((group) => group.title)).toEqual(["Everywhere", "Orders", "Inbox", "An Order", "Assistant", "In a field"]);
    const labels = (title: string) => groups.find((group) => group.title === title)!.shortcuts.map((shortcut) => shortcut.keys.join(" "));
    expect(labels("Everywhere")).toEqual(expect.arrayContaining(["Mod+K", "?", "N", "[", "G I", "G O"]));
    expect(labels("Orders")).toEqual(["J", "K", "Enter"]);
    expect(labels("Inbox")).toEqual(["J", "K", "Enter", "A", "R", "E"]);
    expect(labels("An Order")).toEqual(["]"]);
    expect(labels("Assistant")).toEqual(["]"]);
    // Every text box has the Assistant chat's keys: ↵ sends, ⇧↵ or Ctrl+↵ starts a new line.
    expect(labels("In a field")).toEqual(["Enter"]);
  });

  it("is what the registry would accept: no two shortcuts that can be active together share keys", () => {
    const registry = createShortcutRegistry();
    for (const group of allShortcuts(places).filter((group) => group.scope !== "field")) {
      for (const shortcut of group.shortcuts) registry.register({ ...shortcut, scope: group.scope, action: () => {} });
    }
  });
});

describe("the page a shortcut works on", () => {
  it("knows the pages with their own shortcuts: the Orders, the Inbox, an Order and the Assistant", () => {
    expect(pageScope("/")).toBe("orders");
    expect(pageScope("/inbox")).toBe("inbox");
    expect(pageScope("/orders/0b6c3f1e-1111-2222-3333-444455556666")).toBe("order");
    expect(pageScope("/assistant")).toBe("assistant");
    expect(pageScope("/settings")).toBeUndefined();
    expect(pageScope("/orders")).toBeUndefined();
  });
});

describe("a shortcut's hints", () => {
  it("shows each key as it is printed on the keyboard", () => {
    expect(keyHints(["Mod+K"])).toEqual(["⌘K"]);
    expect(keyHints(["G", "I"])).toEqual(["G", "I"]);
    expect(keyHints(["Enter"])).toEqual(["↵"]);
    expect(keyHints(["Mod+Enter"])).toEqual(["⌘↵"]);
  });

  it("names single keys for assistive technology, but not sequences, which aria-keyshortcuts can't say", () => {
    expect(ariaKeyShortcuts(["Mod+K"])).toBe("Meta+K Control+K");
    expect(ariaKeyShortcuts(["N"])).toBe("N");
    expect(ariaKeyShortcuts(["?"])).toBe("Shift+?");
    expect(ariaKeyShortcuts(["G", "I"])).toBeUndefined();
  });
});
