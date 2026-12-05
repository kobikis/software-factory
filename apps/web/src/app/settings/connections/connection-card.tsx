import type { ConnectionState, ConnectionView } from "@software-factory/foreman";
import { CONNECTION_PURPOSES, CONNECTION_STATE_LABELS, CONNECTION_TITLES, connectionDetailRows } from "@software-factory/foreman/client";
import { CircleAlert, FileLock2 } from "lucide-react";
import type { ReactNode } from "react";
import { CONNECTION_STATE_TONES, TONE_CLASSES } from "@/lib/tones";
import { cn } from "@/lib/utils";

/**
 * One connection's card on the Connections page: what it is for, its state
 * in words and colour, its non-secret details, what's wrong, and its
 * controls. A connection set in the env file says which variables hold it,
 * and its controls are off (a disabled fieldset): the env file wins over the
 * UI. Button, Input and SegmentedControl look locked there by themselves.
 *
 * Later tickets pass each connection's own controls (connect forms,
 * Disconnect, Reconnect) as `controls`, and steps as `children`.
 */
export function ConnectionCard({ connection, controls, children }: { connection: ConnectionView; controls?: ReactNode; children?: ReactNode }) {
  const title = CONNECTION_TITLES[connection.name];
  const id = `connection-${connection.name}`;
  const rows = connectionDetailRows(connection);
  const fromEnv = connection.state === "from-env";
  return (
    <section aria-labelledby={`${id}-heading`} className="flex flex-col gap-4 rounded-xl border border-border-subtle bg-card p-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 max-w-[560px] flex-col gap-1">
          <h2 id={`${id}-heading`} className="m-0 text-sm font-semibold">
            {title}
          </h2>
          <p className="m-0 text-xs leading-relaxed text-muted-foreground">{CONNECTION_PURPOSES[connection.name]}</p>
        </div>
        <ConnectionStateBadge state={connection.state} />
      </header>

      {rows.length > 0 && (
        <dl aria-label={`${title} details`} className="m-0 grid grid-cols-[max-content_minmax(0,1fr)] gap-x-6 gap-y-1.5 text-xs">
          {rows.map((row) => (
            <div key={row.label} className="contents">
              <dt className="text-muted-foreground">{row.label}</dt>
              <dd className="m-0 break-words">{row.value}</dd>
            </div>
          ))}
        </dl>
      )}

      {connection.problem !== undefined && (
        <p className={cn("m-0 flex items-start gap-2 text-xs leading-relaxed", TONE_CLASSES.needsYou.text)}>
          <CircleAlert aria-hidden className="mt-px size-3.5 shrink-0" />
          {connection.problem}
        </p>
      )}

      {fromEnv && (
        <p id={`${id}-env`} className="m-0 flex items-start gap-2 text-xs leading-relaxed text-muted-foreground">
          <FileLock2 aria-hidden className="mt-px size-3.5 shrink-0" />
          <span>
            Its values come from the env file
            {connection.envVariables !== undefined && connection.envVariables.length > 0 && (
              <>
                {" "}
                ({connection.envVariables.map((variable, index) => (
                  <span key={variable}>
                    {index > 0 && ", "}
                    <code className="font-mono">{variable}</code>
                  </span>
                ))}
                )
              </>
            )}
            , which wins over this page. Change them there and restart the factory, or remove them to manage it here.
          </span>
        </p>
      )}

      {children}

      {controls !== undefined && (
        <fieldset
          disabled={fromEnv}
          aria-label={`${title} controls`}
          aria-describedby={fromEnv ? `${id}-env` : undefined}
          className="m-0 flex min-w-0 flex-wrap items-center gap-2.5 border-0 p-0 disabled:cursor-not-allowed"
        >
          {controls}
        </fieldset>
      )}
    </section>
  );
}

/** The state in words, with its colour as a dot: the colour is never the only cue. */
export function ConnectionStateBadge({ state }: { state: ConnectionState }) {
  const tone = TONE_CLASSES[CONNECTION_STATE_TONES[state]];
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-medium", tone.tint, tone.text)}>
      <span aria-hidden className={cn("size-1.5 rounded-full", tone.fill)} />
      {CONNECTION_STATE_LABELS[state]}
    </span>
  );
}
