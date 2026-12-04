/**
 * The keyboard shortcuts (spec #48): one registry of `{ keys, scope, label,
 * action }` entries, which the key handler, the command menu's hints, the **?**
 * overlay and the buttons' key hints all read. Pure, so it can be tested
 * without a browser; `@/hooks/use-shortcuts` holds the app's one registry and
 * its keydown listener.
 *
 * Keys are written as printed: a letter ("N"), "?", "Enter", or a chord with
 * the platform's command key ("Mod+K": ⌘K on a Mac, Ctrl+K elsewhere). Two
 * keys in a row are a sequence (["G", "I"]: G, then I).
 */

/** Where a shortcut works: everywhere, or on one page. */
export type ShortcutScope = "global" | "inbox" | "orders";
/** The page the owner is on, as far as shortcuts care. */
export type PageScope = Exclude<ShortcutScope, "global">;

const SCOPE_TITLES: Readonly<Record<ShortcutScope, string>> = {
  global: "Everywhere",
  inbox: "Inbox",
  orders: "Orders",
};

/** A shortcut's keys and what it does, without the action: what hints show. */
export interface ShortcutDefinition {
  readonly keys: readonly string[];
  readonly scope: ShortcutScope;
  readonly label: string;
}

export interface Shortcut extends ShortcutDefinition {
  readonly action: () => void;
}

/** The shortcuts the app has. Each is registered with its action by whatever performs it. */
export const SHORTCUTS = {
  commandMenu: {
    keys: ["Mod+K"],
    scope: "global",
    label: "Open the command menu",
  },
  help: { keys: ["?"], scope: "global", label: "Show keyboard shortcuts" },
  newOrder: { keys: ["N"], scope: "global", label: "New Order" },
  inboxNext: { keys: ["J"], scope: "inbox", label: "Next item" },
  inboxPrevious: { keys: ["K"], scope: "inbox", label: "Previous item" },
  inboxOpen: {
    keys: ["Enter"],
    scope: "inbox",
    label: "Go to the item's detail",
  },
  inboxApprove: {
    keys: ["A"],
    scope: "inbox",
    label: "Approve (the item's approve-type decision)",
  },
  inboxReject: { keys: ["R"], scope: "inbox", label: "Reject, with a comment" },
  inboxAnswer: { keys: ["E"], scope: "inbox", label: "Answer" },
} as const satisfies Record<string, ShortcutDefinition>;

/** G, then the place's letter: go to a place in the sidebar. */
export function goToShortcut(place: { readonly label: string; readonly goKey: string }): ShortcutDefinition {
  return {
    keys: ["G", place.goKey.toUpperCase()],
    scope: "global",
    label: `Go to ${place.label}`,
  };
}

/** The page whose shortcuts work at `pathname`, if it has any. */
export function pageScope(pathname: string): PageScope | undefined {
  if (pathname === "/inbox") return "inbox";
  if (pathname === "/") return "orders";
  return undefined;
}

/** The parts of a keydown the registry looks at. */
export interface KeyPress {
  readonly key: string;
  readonly target: {
    readonly tagName: string;
    readonly isContentEditable: boolean;
  } | null;
  /** When it was pressed, in milliseconds: a sequence's second key must follow soon. */
  readonly at: number;
  readonly metaKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly altKey?: boolean;
  readonly shiftKey?: boolean;
  readonly repeat?: boolean;
  readonly defaultPrevented?: boolean;
  /** Whether a dialog (New Order, the command menu, a sheet) is open: its keys are its own. */
  readonly dialogOpen?: boolean;
}

/** How long after G the second key of a sequence may come. */
export const SEQUENCE_TIMEOUT_MS = 1500;

const FIELDS = new Set(["INPUT", "TEXTAREA", "SELECT"]);
/** Enter already presses these; shortcuts leave it to them. */
const PRESSABLE = new Set(["BUTTON", "A", "SUMMARY"]);

function normalized(key: string): string {
  if (/^mod\+/i.test(key)) return `Mod+${key.slice(4).toUpperCase()}`;
  return key.length === 1 ? key.toUpperCase() : key;
}

/** The key as the registry writes it, or undefined for a press no shortcut can take. */
function pressedKey({ key, metaKey, ctrlKey, altKey }: KeyPress): string | undefined {
  if (altKey) return undefined;
  if (metaKey || ctrlKey) return key.length === 1 ? `Mod+${key.toUpperCase()}` : undefined;
  return normalized(key);
}

function ignored(press: KeyPress): boolean {
  const { target } = press;
  if (press.repeat || press.defaultPrevented || press.dialogOpen) return true;
  if (target && (FIELDS.has(target.tagName) || target.isContentEditable)) return true;
  return press.key === "Enter" && target !== null && PRESSABLE.has(target.tagName);
}

function inScope(shortcut: ShortcutDefinition, page: PageScope | undefined): boolean {
  return shortcut.scope === "global" || shortcut.scope === page;
}

/** One sequence starts the other (or they're the same keys). */
function overlaps(a: readonly string[], b: readonly string[]): boolean {
  return a.slice(0, b.length).every((key, index) => key === b[index]) || b.slice(0, a.length).every((key, index) => key === a[index]);
}

function scopesMeet(a: ShortcutScope, b: ShortcutScope): boolean {
  return a === b || a === "global" || b === "global";
}

export interface ShortcutGroup {
  readonly scope: ShortcutScope;
  readonly title: string;
  readonly shortcuts: readonly {
    readonly keys: readonly string[];
    readonly label: string;
  }[];
}

export interface ShortcutRegistry {
  /**
   * Adds a shortcut until the returned function removes it. Throws when its
   * keys clash with a shortcut that can be active at the same time: the same
   * keys, or one starting the other's sequence, in the same scope or with a
   * global one.
   */
  register(shortcut: Shortcut): () => void;
  /** Runs the shortcut the key press completes on `page`, and says whether the press was taken (a sequence's first key is too). */
  handle(press: KeyPress, page: PageScope | undefined): boolean;
  /** The registered shortcuts, grouped by scope, global first. The same array until something changes. */
  byScope(): readonly ShortcutGroup[];
  /** Calls `listener` whenever a shortcut is registered or removed. */
  subscribe(listener: () => void): () => void;
}

export function createShortcutRegistry(): ShortcutRegistry {
  let shortcuts: readonly Shortcut[] = [];
  let groups: readonly ShortcutGroup[] | undefined;
  let pending: { key: string; at: number } | undefined;
  const listeners = new Set<() => void>();

  function changed() {
    groups = undefined;
    for (const listener of listeners) listener();
  }

  function find(keys: readonly string[], page: PageScope | undefined): Shortcut | undefined {
    return shortcuts.find(
      (shortcut) => inScope(shortcut, page) && shortcut.keys.length === keys.length && shortcut.keys.every((key, index) => key === keys[index]),
    );
  }

  return {
    register(given) {
      const shortcut: Shortcut = { ...given, keys: given.keys.map(normalized) };
      const clash = shortcuts.find((other) => scopesMeet(other.scope, shortcut.scope) && overlaps(other.keys, shortcut.keys));
      if (clash) {
        const where = clash.scope === "global" ? "" : ` (${SCOPE_TITLES[clash.scope]})`;
        throw new Error(`"${shortcut.keys.join(" ")}" is already "${clash.label}"${where}.`);
      }
      shortcuts = [...shortcuts, shortcut];
      changed();
      return () => {
        shortcuts = shortcuts.filter((other) => other !== shortcut);
        changed();
      };
    },

    handle(press, page) {
      const key = ignored(press) ? undefined : pressedKey(press);
      const previous = pending;
      pending = undefined;
      if (key === undefined) return false;
      if (previous && press.at - previous.at <= SEQUENCE_TIMEOUT_MS) {
        const sequence = find([previous.key, key], page);
        if (sequence) {
          sequence.action();
          return true;
        }
      }
      const single = find([key], page);
      if (single) {
        single.action();
        return true;
      }
      if (shortcuts.some((shortcut) => inScope(shortcut, page) && shortcut.keys.length > 1 && shortcut.keys[0] === key)) {
        pending = { key, at: press.at };
        return true;
      }
      return false;
    },

    byScope() {
      groups ??= (Object.keys(SCOPE_TITLES) as ShortcutScope[])
        .map((scope) => ({
          scope,
          title: SCOPE_TITLES[scope],
          shortcuts: shortcuts.filter((shortcut) => shortcut.scope === scope).map(({ keys, label }) => ({ keys, label })),
        }))
        .filter((group) => group.shortcuts.length > 0);
      return groups;
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** Each key as printed on a key cap, for `<kbd>` hints. */
export function keyHints(keys: readonly string[]): string[] {
  return keys.map((key) => (key === "Enter" ? "↵" : key.replace(/^Mod\+/, "⌘")));
}

/** The `aria-keyshortcuts` value for a single key or chord; undefined for a sequence, which the attribute can't express. */
export function ariaKeyShortcuts(keys: readonly string[]): string | undefined {
  if (keys.length !== 1) return undefined;
  const [key] = keys as [string];
  if (key.startsWith("Mod+")) return `Meta+${key.slice(4)} Control+${key.slice(4)}`;
  return key === "?" ? "Shift+?" : key;
}
