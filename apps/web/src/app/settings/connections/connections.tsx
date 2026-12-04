"use client";

import type { ConnectionView } from "@software-factory/foreman";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { useForemanOrders } from "@/hooks/use-foreman";
import { AssistantModelControls } from "./assistant-model-controls";
import { ConnectionCard } from "./connection-card";
import { SlackCard } from "./slack-card";

/** The connections' cards, live from the Foreman's event stream. */
export function Connections() {
  const { connections } = useForemanOrders();
  if (connections.length === 0) {
    return (
      <div aria-busy="true" aria-label="Loading connections" className="flex flex-col gap-4">
        {[0, 1, 2].map((index) => (
          <Skeleton key={index} className="h-32 rounded-xl" />
        ))}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {connections.map((connection) =>
        connection.name === "slack" ? (
          <SlackCard key={connection.name} connection={connection} />
        ) : (
          <ConnectionCard key={connection.name} connection={connection} controls={controlsFor(connection)} />
        ),
      )}
    </div>
  );
}

/**
 * Each card's controls. The Assistant's model has its own (switched off
 * while the env file sets it); for the others, a connection set in the env
 * file shows Disconnect, switched off, so it's clear why the page can't change it.
 */
function controlsFor(connection: ConnectionView) {
  if (connection.name === "assistant-model") return <AssistantModelControls connection={connection} />;
  if (connection.state !== "from-env") return undefined;
  return (
    <Button type="button" variant="outline" size="sm">
      Disconnect
    </Button>
  );
}
