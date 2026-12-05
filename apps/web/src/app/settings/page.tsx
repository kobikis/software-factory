import { Page } from "@/components/shell/page";
import { ThemeChooser } from "@/components/shell/theme-chooser";
import { ConnectionsOverview } from "./connections-overview";
import { SettingsForm } from "./settings-form";
import { SettingsSection } from "./settings-section";

export default function SettingsPage() {
  return (
    <Page title="Settings" summary="Saved for the whole factory, except Appearance" className="redesigned">
      <div className="flex max-w-[880px] flex-col gap-5">
        <SettingsForm />
        <SettingsSection
          id="connections"
          title="Connections"
          description="Slack, Google for the Assistant, and the Assistant's model: what is connected, and where its values come from."
        >
          <ConnectionsOverview />
        </SettingsSection>
        <SettingsSection
          id="appearance"
          title="Appearance"
          description="The theme follows your system unless you choose one. This browser remembers the choice."
        >
          <ThemeChooser />
        </SettingsSection>
      </div>
    </Page>
  );
}
