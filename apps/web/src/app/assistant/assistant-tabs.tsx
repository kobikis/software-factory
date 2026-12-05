"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { ReactNode } from "react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

const TABS = [
  { id: "tasks", label: "Tasks" },
  { id: "activity", label: "Activity" },
] as const;
type AssistantTab = (typeof TABS)[number]["id"];

/** The Assistant page's tabs: its Tasks (the default), and what it read (`?tab=activity`). */
export function AssistantTabs({ tasks, activity }: { tasks: ReactNode; activity: ReactNode }) {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const tab: AssistantTab = searchParams.get("tab") === "activity" ? "activity" : "tasks";
  const selectTab = (next: string) => router.replace(next === "tasks" ? pathname : `${pathname}?tab=${next}`, { scroll: false });

  return (
    <Tabs value={tab} onValueChange={selectTab} className="gap-4">
      <TabsList variant="line" aria-label="Assistant sections" className="-mt-2 h-9 gap-1 border-b border-border-subtle p-0">
        {TABS.map(({ id, label }) => (
          <TabsTrigger
            key={id}
            value={id}
            className="h-9 flex-none rounded-none border-0 border-b-2 border-transparent px-3 text-sm text-muted-foreground after:hidden data-[state=active]:border-primary data-[state=active]:text-foreground"
          >
            {label}
          </TabsTrigger>
        ))}
      </TabsList>
      <TabsContent value="tasks">{tasks}</TabsContent>
      <TabsContent value="activity">{activity}</TabsContent>
    </Tabs>
  );
}
