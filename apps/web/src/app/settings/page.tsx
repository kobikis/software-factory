import { Page } from "@/components/shell/page";
import { ThemeChooser } from "@/components/shell/theme-chooser";
import { getForeman } from "@/server/foreman";
import { sandboxNetworkView } from "@/server/sandbox-network";
import { ConnectionsOverview } from "./connections-overview";
import { DiffCheckSettings } from "./diff-check-settings";
import { SandboxNetwork } from "./sandbox-network";
import { SettingsForm } from "./settings-form";
import { SettingsSection } from "./settings-section";

// The sandbox network is the running server's env file's choice (FACTORY_SANDBOX_EGRESS), not the build's,
// and each Target Repo's Diff check settings are read from its Run Recipe when the page loads.
export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const foreman = getForeman();
  await foreman.ready();
  const diffChecks = await foreman.diffCheckSettings();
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
          id="sandboxes"
          title="Sandboxes"
          description="Where agents in their sandboxes may connect. Set in the env file (README, “Sandbox network”)."
        >
          <SandboxNetwork view={sandboxNetworkView()} />
        </SettingsSection>
        <SettingsSection
          id="diff-check"
          title="Diff check"
          description="What code checks in each Implementer pass before any Reviewer, per Target Repo. Set in the Run Recipe's Diff check section on the default branch (README, “Diff check settings”)."
        >
          <DiffCheckSettings repos={diffChecks} />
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
