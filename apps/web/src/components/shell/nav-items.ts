import { SETTINGS_PAGES } from "@software-factory/foreman/client";
import { BookOpen, Inbox, LayoutGrid, Settings, Settings2, type LucideIcon } from "lucide-react";

/**
 * The app's places, in sidebar order: the Inbox, the Factory's places, then
 * General settings. The sidebar draws them in their groups;
 * the command menu's Go to and the G-then-letter shortcuts read NAV_ITEMS.
 */
export interface NavItem {
  readonly href: string;
  readonly label: string;
  readonly icon: LucideIcon;
  /** The key after G that goes here. */
  readonly goKey: string;
}

/** A group of places in the sidebar: its name over its places. */
export interface NavGroup {
  readonly id: "factory";
  readonly label: string;
  readonly items: readonly NavItem[];
}

/** The Inbox, with its unread count: at the top. */
export const INBOX_PLACE: NavItem = { href: "/inbox", label: "Inbox", icon: Inbox, goKey: "i" };

export const NAV_GROUPS: readonly NavGroup[] = [
  {
    id: "factory",
    label: "Factory",
    items: [
      { href: "/", label: "Orders", icon: LayoutGrid, goKey: "o" },
      { href: "/brain", label: "Brain", icon: BookOpen, goKey: "b" },
      { href: SETTINGS_PAGES.factory.path, label: SETTINGS_PAGES.factory.title, icon: Settings2, goKey: "f" },
    ],
  },
];

/** Slack and Appearance: at the bottom. */
export const GENERAL_SETTINGS_PLACE: NavItem = { href: SETTINGS_PAGES.general.path, label: SETTINGS_PAGES.general.title, icon: Settings, goKey: "s" };

/** Every place, in sidebar order. */
export const NAV_ITEMS: readonly NavItem[] = [INBOX_PLACE, ...NAV_GROUPS.flatMap((group) => group.items), GENERAL_SETTINGS_PLACE];

/**
 * Whether the page at `pathname` belongs to the place: an Order's page belongs
 * to Orders. General settings is `/settings` itself, so Factory settings
 * under it isn't General's.
 */
export function isActiveNavItem(item: NavItem, pathname: string): boolean {
  if (item.href === "/") return pathname === "/" || pathname.startsWith("/orders/");
  if (item.href === GENERAL_SETTINGS_PLACE.href) return pathname === item.href;
  return pathname === item.href || pathname.startsWith(`${item.href}/`);
}
