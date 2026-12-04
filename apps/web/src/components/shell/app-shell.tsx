"use client";

import { Menu } from "lucide-react";
import { usePathname } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Toaster } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ForemanProvider } from "@/hooks/use-foreman";
import { cn } from "@/lib/utils";
import { NewOrderDialog } from "../new-order-dialog";
import { FactoryName, Sidebar } from "./sidebar";

/** Pages drawn without the shell: the login, which comes before the owner's session. */
const BARE_PAGES = ["/login"];

/** Pages redesigned on the design system, which the older rules in globals.css (`.legacy-page`) no longer touch. */
const REDESIGNED_PAGES = ["/"];

/**
 * The frame around every page but the login: the sidebar (a Sheet behind a
 * menu button at phone width), the one live connection to the Foreman, the
 * toaster and tooltips. A page needs nothing to join it: whatever a route
 * renders goes in the content column, and should be a `<main>` (PageHeader
 * draws its title bar).
 */
export function AppShell({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  if (BARE_PAGES.includes(pathname)) {
    return <div className="legacy-page">{children}</div>;
  }
  return (
    <ForemanProvider>
      <TooltipProvider>
        <div className="flex min-h-dvh flex-col md:flex-row">
          <aside
            aria-label="Factory"
            className="sticky top-0 hidden h-dvh w-sidebar shrink-0 border-r border-border bg-sidebar md:block"
          >
            <Sidebar />
          </aside>
          <MobileBar />
          <div className={cn("min-w-0 flex-1", !REDESIGNED_PAGES.includes(pathname) && "legacy-page")}>{children}</div>
        </div>
        <NewOrderDialog />
        <Toaster position="bottom-right" />
      </TooltipProvider>
    </ForemanProvider>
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
          <SheetDescription className="sr-only">The factory&apos;s places, Target Repos and Cost.</SheetDescription>
          <Sidebar />
        </SheetContent>
      </Sheet>
      <FactoryName />
    </div>
  );
}
