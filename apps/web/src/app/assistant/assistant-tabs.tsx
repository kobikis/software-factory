"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { SECTION_TAB_TRIGGER, Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ASSISTANT_TABS, type AssistantTab } from "./assistant-tab";

/** The Assistant page's tabs; the selected one is in `?tab=`, Chat by default. */
export function AssistantTabs({ initial, panels }: { initial: AssistantTab; panels: Readonly<Record<AssistantTab, ReactNode>> }) {
  const router = useRouter();
  const pathname = usePathname();
  const [tab, setTab] = useState(initial);
  // A link to another tab (a Task's "What it looked up") renders the page again with it.
  useEffect(() => setTab(initial), [initial]);
  const select = (next: string) => {
    const chosen = ASSISTANT_TABS.find((candidate) => candidate.id === next)?.id ?? "chat";
    setTab(chosen);
    router.replace(chosen === "chat" ? pathname : `${pathname}?tab=${chosen}`, { scroll: false });
  };

  return (
    <Tabs value={tab} onValueChange={select} className="gap-4">
      <TabsList variant="line" aria-label="Assistant sections" className="h-9 gap-1 border-b border-border-subtle p-0">
        {ASSISTANT_TABS.map(({ id, label }) => (
          <TabsTrigger
            key={id}
            value={id}
            className={SECTION_TAB_TRIGGER}
          >
            {label}
          </TabsTrigger>
        ))}
      </TabsList>
      {ASSISTANT_TABS.map(({ id }) => (
        <TabsContent key={id} value={id}>
          {panels[id]}
        </TabsContent>
      ))}
    </Tabs>
  );
}
