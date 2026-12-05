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

/**
 * Where a shortcut works: everywhere, on one page, or inside the field being
 * typed in (`field`: the field handles it itself, see `@/lib/field-submit`; the
 * registry never fires while typing).
 */
export type ShortcutScope = "global" | "orders" | "inbox" | "order" | "assistant" | "field";
/** The page the owner is on, as far as shortcuts care. */
export type PageScope = Exclude<ShortcutScope, "global" | "field">;

/** Each scope's heading, in the order the **?** overlay lists them. */
const SCOPE_TITLES: Readonly<Record<ShortcutScope, string>> = {
  global: "Everywhere",
  orders: "Orders",
  inbox: "Inbox",
  order: "An Order",
  assistant: "Assistant",
  field: "In a field",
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
  sidebarToggle: { keys: ["["], scope: "global", label: "Collapse or expand the sidebar" },
  ordersNext: { keys: ["J"], scope: "orders", label: "Next Order in the list" },
  ordersPrevious: { keys: ["K"], scope: "orders", label: "Previous Order in the list" },
  ordersOpen: { keys: ["Enter"], scope: "orders", label: "Open the selected Order" },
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
    label: "Approve (the item's approve-type decision); A again or Enter confirms",
  },
  inboxReject: { keys: ["R"], scope: "inbox", label: "Reject (with a comment where it's used)" },
  inboxAnswer: { keys: ["E"], scope: "inbox", label: "Answer" },
  orderRailToggle: { keys: ["]"], scope: "order", label: "Collapse or expand the side panel" },
  assistantSideToggle: { keys: ["]"], scope: "assistant", label: "Collapse or expand the side panel" },
  fieldSubmit: { keys: ["Mod+Enter"], scope: "field", label: "Send what you typed (an answer, a comment, a new Order)" },
  chatSend: { keys: ["Enter"], scope: "field", label: "Send a message to the Assistant (⇧↵ or Ctrl+↵ for a new line)" },
} as const satisfies Record<string, ShortcutDefinition>;

/**
 * Every shortcut the app has, by scope, in the overlay's order: the G-key
 * jumps to `places` and SHORTCUTS, whichever page is open.
 */
export function allShortcuts(places: readonly { readonly label: string; readonly goKey: string }[]): readonly ShortcutGroup[] {
  const definitions: readonly ShortcutDefinition[] = [...Object.values(SHORTCUTS), ...places.map(goToShortcut)];
  return (Object.keys(SCOPE_TITLES) as ShortcutScope[])
    .map((scope) => ({
      scope,
      title: SCOPE_TITLES[scope],
      shortcuts: definitions.filter((shortcut) => shortcut.scope === scope).map(({ keys, label }) => ({ keys, label })),
    }))
    .filter((group) => group.shortcuts.length > 0);
}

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
  if (pathname === "/assistant") return "assistant";
  if (/^\/orders\/[^/]+$/.test(pathname)) return "order";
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
  if (/^mod\+/i.test(key)) return `Mod+${normalized(key.slice(4))}`;
  return key.length === 1 ? key.toUpperCase() : key;
}

/** The key as the registry writes it, or undefined for a press no shortcut can take. */
function pressedKey({ key, metaKey, ctrlKey, altKey }: KeyPress): string | undefined {
  if (altKey) return undefined;
  if (metaKey || ctrlKey) return key.length === 1 ? `Mod+${key.toUpperCase()}` : undefined;
  return normalized(key);
}

/**
 * Chords that work even while typing in a field, when pressed with ⌘: Cmd+K types nothing, so ⌘K opens the command
 * menu from anywhere. Ctrl+K doesn't (it deletes to the end of the line on a Mac).
 */
const FIELD_SAFE_CHORDS = new Set(["Mod+K"]);

function ignored(press: KeyPress): boolean {
  const { target } = press;
  if (press.repeat || press.defaultPrevented || press.dialogOpen) return true;
  const inField = target !== null && (FIELDS.has(target.tagName) || target.isContentEditable);
  if (inField) return !(press.metaKey && !press.ctrlKey && FIELD_SAFE_CHORDS.has(pressedKey(press) ?? ""));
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
}

export function createShortcutRegistry(): ShortcutRegistry {
  let shortcuts: readonly Shortcut[] = [];
  let pending: { key: string; at: number } | undefined;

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
      return () => {
        shortcuts = shortcuts.filter((other) => other !== shortcut);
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
  };
}

/** Each key as printed on a key cap, for `<kbd>` hints. */
export function keyHints(keys: readonly string[]): string[] {
  return keys.map((key) => key.replace(/^Mod\+/, "⌘").replace(/Enter$/, "↵"));
}

/** The `aria-keyshortcuts` value for a single key or chord; undefined for a sequence, which the attribute can't express. */
export function ariaKeyShortcuts(keys: readonly string[]): string | undefined {
  if (keys.length !== 1) return undefined;
  const [key] = keys as [string];
  if (key.startsWith("Mod+")) return `Meta+${key.slice(4)} Control+${key.slice(4)}`;
  return key === "?" ? "Shift+?" : key;
}
