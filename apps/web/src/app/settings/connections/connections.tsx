"use client";

import type { ConnectionView, SettingsPageName } from "@software-factory/foreman";
import { CONNECTION_SETTINGS_PAGES } from "@software-factory/foreman/client";
import { Skeleton } from "@/components/ui/skeleton";
import { useForemanOrders } from "@/hooks/use-foreman";
import { AssistantModelControls } from "./assistant-model-controls";
import { ConnectionCard } from "./connection-card";
import { FactoryClaudeCard } from "./factory-claude-card";
import { GitHubCard } from "./github-card";
import { GoogleCard } from "./google-card";
import { SlackCard } from "./slack-card";
import { TelegramCard } from "./telegram-card";

/** The cards of the connections on one Settings page (CONNECTION_SETTINGS_PAGES), live from the Foreman's event stream. */
export function Connections({ on }: { on: SettingsPageName }) {
  const { connections } = useForemanOrders();
  if (connections.length === 0) {
    const expected = Object.values(CONNECTION_SETTINGS_PAGES).filter((page) => page === on).length;
    return (
      <div aria-busy="true" aria-label="Loading connections" className="flex flex-col gap-4">
        {Array.from({ length: expected }, (_, index) => (
          <Skeleton key={index} className="h-32 rounded-xl" />
        ))}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {connections.filter((connection) => CONNECTION_SETTINGS_PAGES[connection.name] === on).map((connection) => (
        <ConnectionFor key={connection.name} connection={connection} />
      ))}
    </div>
  );
}

/** Each connection's own card: its controls are switched off while the env file sets it. */
function ConnectionFor({ connection }: { connection: ConnectionView }) {
  switch (connection.name) {
    case "factory-claude":
      return <FactoryClaudeCard connection={connection} />;
    case "slack":
      return <SlackCard connection={connection} />;
    case "telegram":
      return <TelegramCard connection={connection} />;
    case "google-assistant":
      return <GoogleCard connection={connection} />;
    case "github-assistant":
      return <GitHubCard connection={connection} />;
    case "assistant-model":
      return <ConnectionCard connection={connection} controls={<AssistantModelControls connection={connection} />} />;
  }
}
