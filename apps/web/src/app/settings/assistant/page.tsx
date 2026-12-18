import { MEMORY_EXTERNAL_LABEL, SETTINGS_PAGES } from "@software-factory/foreman/client";
import { Page } from "@/components/shell/page";
import { getForeman } from "@/server/foreman";
import { Connections } from "../connections/connections";
import { SecretsNote } from "../connections/secrets-note";
import { CollapsibleSettingsSection } from "../collapsible-settings-section";
import { SettingsSection } from "../settings-section";
import { AssistantSkills } from "../skills/skill-library";
import { AssistantMemory } from "./assistant-memory";
import { McpConnections } from "./mcp-connections";
import { MorningDigest } from "./morning-digest";

// Where connection secrets are kept is the running server's choice, and the Assistant skills are read from the Brain when the page loads.
export const dynamic = "force-dynamic";

/**
 * Assistant settings: the Assistant's own, in its own trust zone. Its model,
 * GitHub for the Assistant, its MCP connections (through which it reaches
 * Google's Gmail, Calendar and Drive), the Assistant skills and its Memory.
 */
export default async function AssistantSettingsPage() {
  const skills = await getForeman().skills.list();
  return (
    <Page title={SETTINGS_PAGES.assistant.title} summary="The Assistant's own, in its own trust zone" className="redesigned">
      <div className="flex max-w-[880px] flex-col gap-5">
        <SecretsNote />
        <Connections on="assistant" />
        <SettingsSection id="morning-digest" title="Morning digest" description="What the Assistant tells you unasked, first thing on weekdays.">
          <MorningDigest />
        </SettingsSection>
        <SettingsSection
          id="mcp-connections"
          title="MCP connections"
          description={
            <>
              Remote MCP servers the Assistant may use, reached only through its gateway: Google&apos;s Gmail, Calendar and Drive servers are how it
              reaches your mail, calendar and files. Each tool is Off (reaches nothing), Ask (you approve each
              call in the Inbox) or On (the Assistant calls it without asking, writes included), and starts at Ask. Setting Ask or On keeps the tool
              as you see it here.
            </>
          }
        >
          <McpConnections />
        </SettingsSection>
        <AssistantSkills view={skills} />
        <CollapsibleSettingsSection
          id="memory"
          title="Memory"
          description={
            <>
              Your facts, which go with every Task. What the Assistant remembers: past Tasks it can recall, and its digests, newest first. A Task that read mail, the calendar, Drive or the web
              could have been steered by what it read, so its memory is marked {MEMORY_EXTERNAL_LABEL}. Forget anything that looks wrong.
            </>
          }
        >
          <AssistantMemory />
        </CollapsibleSettingsSection>
      </div>
    </Page>
  );
}
