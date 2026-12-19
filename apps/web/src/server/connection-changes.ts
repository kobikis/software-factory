import { type ConnectionChangeReason, type ConnectionReport, type ConnectionSecrets, type Foreman } from "@software-factory/foreman";
import { effectiveEnv, resolveConnections, type FactoryConnectionName, type ResolvedConnections } from "./connections";

/**
 * What the connection cards' server sides share (README "Connections"):
 * one change at a time, and the env file winning over the page.
 */

export type Env = Readonly<Record<string, string | undefined>>;

/** What a connection's server side works with. */
export interface ConnectorContext {
  readonly foreman: Foreman;
  /** Where the connection's values are kept: the Keychain in production. */
  readonly secrets: ConnectionSecrets;
  /** The env file's values, which win over the Keychain's. */
  readonly env: () => Env;
  /** Hands the env with connection values filled in to whatever reads it when it starts something (new Runs, the Supervisor). */
  readonly setConnectionEnv: (env: Env) => void;
  readonly now: () => Date;
}

/** Runs each piece of work after every earlier one has finished, so two changes never interleave their writes. */
export function serialQueue(): <T>(work: () => Promise<T>) => Promise<T> {
  let queue: Promise<unknown> = Promise.resolve();
  return <T>(work: () => Promise<T>): Promise<T> => {
    const next = queue.then(work, work);
    queue = next.catch(() => undefined);
    return next;
  };
}

/** Tells the Foreman a connection's state and why. Its refusals never repeat a value. */
export async function recordConnection(
  foreman: Foreman,
  report: ConnectionReport,
  reason: ConnectionChangeReason,
  options: { readonly onlyIfChanged?: boolean } = {},
): Promise<void> {
  const result = await foreman.setConnectionState(report, reason, options);
  if (!result.ok) console.error(`Couldn't record the ${report.name} connection's state: ${result.error}`);
}

/**
 * The steps every change to a connection takes: resolve its values (env
 * file, then Keychain), refuse while the env file sets it (`what` names it,
 * e.g. "Claude for the factory"), and hand the connection env on.
 */
export function connectionChanges(context: ConnectorContext, name: FactoryConnectionName, what: string) {
  async function resolved(): Promise<{
    env: Env;
    connections: ResolvedConnections;
  }> {
    const env = context.env();
    return { env, connections: await resolveConnections(env, context.secrets) };
  }

  return {
    resolved,

    /** Refused while the env file sets the connection. */
    async envRefusal(): Promise<{ ok: false; status: 409; error: string } | undefined> {
      const connection = (await resolved()).connections[name];
      if (connection.source !== "env") return undefined;
      return {
        ok: false,
        status: 409,
        error: `The env file sets ${what} (${Object.keys(connection.values).join(", ")}). Change it there, or remove it to manage it here.`,
      };
    },

    /** Hands the connection env as it is now to whatever reads it when it starts something: new Runs, the Supervisor. */
    async refreshConnectionEnv(): Promise<void> {
      const { env, connections } = await resolved();
      context.setConnectionEnv(effectiveEnv(env, connections));
    },
  };
}
