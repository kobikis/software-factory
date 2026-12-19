import { SETTINGS_PAGES } from "@software-factory/foreman/client";
import { Page } from "@/components/shell/page";
import { agentModeView } from "@/server/agent-mode-connection";
import { getForeman } from "@/server/foreman";
import { sandboxNetworkView } from "@/server/sandbox-network";
import { AgentsSection } from "../agents-section";
import { RestartWhenIdle } from "../restart-when-idle";
import { Connections } from "../connections/connections";
import { SecretsNote } from "../connections/secrets-note";
import { DiffCheckSettings } from "../diff-check-settings";
import { SandboxNetwork } from "../sandbox-network";
import { SettingsForm } from "../settings-form";
import { SettingsSection } from "../settings-section";
import { FactorySkills } from "../skills/skill-library";
import { McpConnections } from "../mcp-connections";

// How agents run is what the server settled at its start (README "Agents"), and the sandbox network is the running server's env file's choice (FACTORY_SANDBOX_EGRESS), not the build's;
// each Target Repo's Diff check settings are read from its Run Recipe, and the Factory skills from the Brain, when the page loads.
export const dynamic = "force-dynamic";

/**
 * Factory settings: the factory's own. Agents and Claude for the factory
 * (how its agents run, and on what), Restart (when idle), the Limits, Models, Coding Hours,
 * Supervisor and Lessons, Sandboxes, Diff check, the MCP connections, and the
 * Factory skills with the Built-in skills.
 */
export default async function FactorySettingsPage() {
  const agentMode = agentModeView();
  const foreman = getForeman();
  await foreman.ready();
  const diffChecks = await foreman.diffCheckSettings();
  const skills = await foreman.skills.list();
  return (
    <Page title={SETTINGS_PAGES.factory.title} summary="Saved for the whole factory" className="redesigned">
      <div className="flex max-w-[880px] flex-col gap-5">
        <AgentsSection {...agentMode} />
        <SecretsNote />
        <Connections on="factory" />
        <SettingsSection
          id="mcp-connections"
          title="MCP connections"
          description={
            <>
              Remote MCP servers your Runs may use, reached only through the sandbox gateway, which holds their credentials. Each connection reaches only the agent roles and Target Repos
              you tick, both empty at first. Each tool is Off (reaches nothing), Ask (you approve each call in the Inbox) or On (runs as the agent works), per agent role, and starts Off.
            </>
          }
        >
          <McpConnections />
        </SettingsSection>
        <RestartWhenIdle underService={agentMode.underService} />
        <SettingsForm />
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
        <FactorySkills view={skills} />
      </div>
    </Page>
  );
}
