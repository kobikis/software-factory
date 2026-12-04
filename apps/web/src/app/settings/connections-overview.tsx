"use client";

import { CONNECTION_TITLES } from "@software-factory/foreman/client";
import { ChevronRight } from "lucide-react";
import Link from "next/link";
import { useForemanOrders } from "@/hooks/use-foreman";
import { ConnectionStateBadge } from "./connections/connection-card";

/** Settings' Connections section: each connection's state at a glance, and the way to the Connections page. */
export function ConnectionsOverview() {
  const { connections } = useForemanOrders();
  return (
    <>
      {connections.length > 0 && (
        <ul aria-label="Connection states" className="m-0 flex list-none flex-col gap-2 p-0 text-sm">
          {connections.map((connection) => (
            <li key={connection.name} className="flex flex-wrap items-center justify-between gap-2">
              <span>{CONNECTION_TITLES[connection.name]}</span>
              <ConnectionStateBadge state={connection.state} />
            </li>
          ))}
        </ul>
      )}
      <Link href="/settings/connections" className="inline-flex w-fit items-center gap-1 text-sm font-medium text-link hover:underline">
        Manage connections
        <ChevronRight aria-hidden className="size-3.5" />
      </Link>
    </>
  );
}
