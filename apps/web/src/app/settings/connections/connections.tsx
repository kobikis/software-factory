"use client";

import type { ConnectionView, SettingsPageName } from "@software-factory/foreman";
import { CONNECTION_SETTINGS_PAGES } from "@software-factory/foreman/client";
import { Skeleton } from "@/components/ui/skeleton";
import { useForemanOrders } from "@/hooks/use-foreman";
import { CodexCard } from "./codex-card";
import { FactoryClaudeCard } from "./factory-claude-card";
import { SlackCard } from "./slack-card";

/** The connections the factory has a card for: Claude for the factory and Codex (Factory settings), and Slack (General settings). */
const CARDS = ["factory-claude", "codex", "slack"] as const satisfies readonly ConnectionView["name"][];

type CardName = (typeof CARDS)[number];

function hasCard(connection: ConnectionView): connection is ConnectionView & { readonly name: CardName } {
  return (CARDS as readonly string[]).includes(connection.name);
}

/** The cards of the connections on one Settings page (CONNECTION_SETTINGS_PAGES), live from the Foreman's event stream. */
export function Connections({ on }: { on: SettingsPageName }) {
  const { connections } = useForemanOrders();
  if (connections.length === 0) {
    const expected = CARDS.filter((name) => CONNECTION_SETTINGS_PAGES[name] === on).length;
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
      {connections.filter(hasCard).filter((connection) => CONNECTION_SETTINGS_PAGES[connection.name] === on).map((connection) => (
        <ConnectionFor key={connection.name} connection={connection} />
      ))}
    </div>
  );
}

/** Each connection's own card: its controls are switched off while the env file sets it. */
function ConnectionFor({ connection }: { connection: ConnectionView & { readonly name: CardName } }) {
  switch (connection.name) {
    case "factory-claude":
      return <FactoryClaudeCard connection={connection} />;
    case "codex":
      return <CodexCard connection={connection} />;
    case "slack":
      return <SlackCard connection={connection} />;
  }
}
