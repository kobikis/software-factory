import { SETTINGS_PAGES } from "@software-factory/foreman/client";
import { redirect } from "next/navigation";
import { SidePanel } from "@/components/resizable-panel";
import { Page } from "@/components/shell/page";
import { PANELS } from "@/lib/panels";
import { SHORTCUTS } from "@/lib/shortcuts";
import { AssistantActivity } from "./assistant-activity";
import { AssistantChat } from "./assistant-chat";
import { AssistantNotes } from "./assistant-notes";
import { AssistantNotices } from "./assistant-notices";
import { AssistantReach } from "./assistant-reach";
import { AssistantSchedules } from "./assistant-schedules";
import { assistantTab } from "./assistant-tab";
import { AssistantTabs } from "./assistant-tabs";
import { AssistantTodos } from "./assistant-todos";
import { AssistantWatches } from "./assistant-watches";

export default async function AssistantPage({ searchParams }: PageProps<"/assistant">) {
  const { tab, task, chat } = await searchParams;
  // Memory moved to Assistant settings.
  if (tab === "memory") redirect(`${SETTINGS_PAGES.assistant.path}#memory`);
  return (
    <Page title="Assistant" summary="Read-only research, in its own trust zone" className="redesigned pb-0">
      <AssistantTabs
        initial={assistantTab(tab)}
        panels={{
          chat: (
            <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_auto]">
              <AssistantChat initialChat={typeof chat === "string" && chat !== "" ? chat : undefined} />
              <SidePanel
                panel={PANELS.assistantSide}
                shortcut={SHORTCUTS.assistantSideToggle}
                label="Schedules, watches, digest and urgent news"
                className="lg:sticky lg:top-6"
                contentClassName="gap-5"
              >
                <AssistantSchedules />
                <AssistantWatches />
                <AssistantNotices />
                <AssistantReach />
              </SidePanel>
            </div>
          ),
          activity: <AssistantActivity taskId={typeof task === "string" ? task : undefined} />,
          notes: <AssistantNotes />,
          todos: <AssistantTodos />,
        }}
      />
    </Page>
  );
}
