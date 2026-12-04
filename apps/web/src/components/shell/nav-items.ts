import { BookOpen, Inbox, LayoutGrid, MessageSquare, Settings, type LucideIcon } from "lucide-react";

/**
 * The app's places, in sidebar order. The sidebar draws them; the command
 * menu's Places and the G-then-letter shortcuts should read them too.
 */
export interface NavItem {
  readonly href: string;
  readonly label: string;
  readonly icon: LucideIcon;
  /** The key after G that goes here. */
  readonly goKey: string;
}

export const NAV_ITEMS: readonly NavItem[] = [
  { href: "/inbox", label: "Inbox", icon: Inbox, goKey: "i" },
  { href: "/", label: "Orders", icon: LayoutGrid, goKey: "o" },
  { href: "/assistant", label: "Assistant", icon: MessageSquare, goKey: "a" },
  { href: "/brain", label: "Brain", icon: BookOpen, goKey: "b" },
  { href: "/settings", label: "Settings", icon: Settings, goKey: "s" },
];

/** Whether the page at `pathname` belongs to the place: an Order's page belongs to Orders. */
export function isActiveNavItem(item: NavItem, pathname: string): boolean {
  if (item.href === "/") return pathname === "/" || pathname.startsWith("/orders/");
  return pathname === item.href || pathname.startsWith(`${item.href}/`);
}
