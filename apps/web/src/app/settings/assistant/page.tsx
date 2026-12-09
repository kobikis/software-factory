import { MEMORY_EXTERNAL_LABEL, SETTINGS_PAGES } from "@software-factory/foreman/client";
import { Page } from "@/components/shell/page";
import { getForeman } from "@/server/foreman";
import { Connections } from "../connections/connections";
import { SecretsNote } from "../connections/secrets-note";
import { SettingsSection } from "../settings-section";
import { AssistantSkills } from "../skills/skill-library";
import { AssistantMemory } from "./assistant-memory";

// Where connection secrets are kept is the running server's choice, and the Assistant skills are read from the Brain when the page loads.
export const dynamic = "force-dynamic";

/**
 * Assistant settings: the Assistant's own, in its own trust zone. Its model,
 * Google and GitHub for the Assistant, the Assistant skills and its Memory.
 */
export default async function AssistantSettingsPage() {
  const skills = await getForeman().skills.list();
  return (
    <Page title={SETTINGS_PAGES.assistant.title} summary="The Assistant's own, in its own trust zone" className="redesigned">
      <div className="flex max-w-[880px] flex-col gap-5">
        <SecretsNote />
        <Connections on="assistant" />
        <AssistantSkills view={skills} />
        <SettingsSection
          id="memory"
          title="Memory"
          description={
            <>
              What the Assistant remembers: past Tasks it can recall, and its digests, newest first. A Task that read mail, the calendar, Drive or the web
              could have been steered by what it read, so its memory is marked {MEMORY_EXTERNAL_LABEL}. Forget anything that looks wrong.
            </>
          }
        >
          <AssistantMemory />
        </SettingsSection>
      </div>
    </Page>
  );
}
