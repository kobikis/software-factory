"use client";

import { Menu } from "lucide-react";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ForemanProvider } from "@/hooks/use-foreman";
import { PANELS } from "@/lib/panels";
import { SHORTCUTS } from "@/lib/shortcuts";
import { CommandMenu } from "../command-menu";
import { NewOrderDialog } from "../new-order-dialog";
import { ResizeHandle, usePanelShortcut } from "../resizable-panel";
import { Keyboard } from "./keyboard";
import { FactoryName, Sidebar, SIDEBAR_ID } from "./sidebar";

/** Pages drawn without the shell: the login, which comes before the owner's session. */
const BARE_PAGES = ["/login"];

/**
 * The frame around every page but the login: the sidebar (a Sheet behind a
 * menu button at phone width), the one live connection to the Foreman, the
 * toaster and tooltips, the New Order dialog, the command menu and the
 * keyboard shortcuts. A page needs nothing to join it: whatever a route
 * renders goes in the content column, and should be a `<main>` (PageHeader
 * draws its title bar).
 */
export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  if (BARE_PAGES.includes(pathname)) {
    return children;
  }
  return (
    <ForemanProvider>
      <TooltipProvider>
        <div className="flex min-h-dvh flex-col md:flex-row">
          <DesktopSidebar />
          <MobileBar />
          <div className="legacy-page min-w-0 flex-1">{children}</div>
        </div>
        <NewOrderDialog />
        <CommandMenu />
        <Keyboard />
        <Toaster position="bottom-right" />
      </TooltipProvider>
    </ForemanProvider>
  );
}

/**
 * The sidebar on wider screens: as wide as the owner dragged it (the variable
 * the head script sets before the first paint), or collapsed to an icon rail
 * by its button, **[** or its handle.
 */
function DesktopSidebar() {
  usePanelShortcut(PANELS.sidebar, SHORTCUTS.sidebarToggle);
  return (
    <aside
      id={SIDEBAR_ID}
      aria-label="Factory"
      className="sticky top-0 hidden h-dvh shrink-0 border-r border-border bg-sidebar md:block md:w-(--panel-sidebar-width) sidebar-collapsed:w-14"
    >
      <Sidebar collapsible />
      <ResizeHandle panel={PANELS.sidebar} controls={SIDEBAR_ID} className="-right-1" />
    </aside>
  );
}

/** At phone width: the factory's name and a menu button that opens the sidebar as a Sheet. */
function MobileBar() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  // Following a link in the Sheet closes it.
  useEffect(() => setOpen(false), [pathname]);
  return (
    <div className="sticky top-0 z-40 flex items-center gap-2 border-b border-border bg-sidebar px-4 py-2 md:hidden">
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger asChild>
          <Button variant="ghost" size="icon" aria-label="Open menu">
            <Menu aria-hidden />
          </Button>
        </SheetTrigger>
        <SheetContent side="left" className="w-sidebar max-w-[85vw] gap-0 border-border bg-sidebar p-0 sm:max-w-sidebar">
          <SheetTitle className="sr-only">Menu</SheetTitle>
          <SheetDescription className="sr-only">The Inbox, the Factory&apos;s and the Assistant&apos;s places, and General settings.</SheetDescription>
          <Sidebar />
        </SheetContent>
      </Sheet>
      <FactoryName />
    </div>
  );
}
