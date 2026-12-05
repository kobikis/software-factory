import { Suspense } from "react";
import { SidePanel } from "@/components/resizable-panel";
import { Page } from "@/components/shell/page";
import { PANELS } from "@/lib/panels";
import { SHORTCUTS } from "@/lib/shortcuts";
import { AssistantActivity } from "./assistant-activity";
import { AssistantChat } from "./assistant-chat";
import { AssistantNotices } from "./assistant-notices";
import { AssistantReach } from "./assistant-reach";
import { AssistantSchedules } from "./assistant-schedules";
import { AssistantTabs } from "./assistant-tabs";

export default function AssistantPage() {
  return (
    <Page title="Assistant" summary="Read-only research, in its own trust zone" className="redesigned pb-0">
      <Suspense>
        <AssistantTabs
          tasks={
            <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_auto]">
              <AssistantChat />
              <SidePanel
                panel={PANELS.assistantSide}
                shortcut={SHORTCUTS.assistantSideToggle}
                label="Schedules, digest and urgent news"
                className="lg:sticky lg:top-6"
                contentClassName="gap-5"
              >
                <AssistantSchedules />
                <AssistantNotices />
                <AssistantReach />
              </SidePanel>
            </div>
          }
          activity={<AssistantActivity />}
        />
      </Suspense>
    </Page>
  );
}
