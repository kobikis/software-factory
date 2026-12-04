import { App, LogLevel } from "@slack/bolt";
import type { Foreman } from "@software-factory/foreman";
import { webClientSlackApi } from "./slack-api.ts";
import { createSlackSurface, type MessageEvent, type SlackSurface } from "./slack-surface.ts";

/** Routes the Bolt events the Slack Surface understands to it. */
export function attachSlackSurface(app: App, surface: SlackSurface): void {
  app.event("app_mention", async ({ event }) => {
    await surface.onAppMention(event);
  });
  app.message(async ({ message, context }) => {
    // Every message subtype is a variant of this shape; the Surface ignores the ones it doesn't handle.
    await surface.onMessage(message as MessageEvent, context.botUserId);
  });
}

export interface SocketModeOptions {
  readonly foreman: Foreman;
  /** `xoxb-…` bot token. */
  readonly botToken: string;
  /** `xapp-…` app-level token with `connections:write`. */
  readonly appToken: string;
  /** Channel id where Orders started on another Surface get their thread. */
  readonly factoryChannel: string;
}

/** Connects the Slack Surface to Slack over Socket Mode: no public URL needed. */
export async function startSlackSocketMode(options: SocketModeOptions): Promise<{ stop(): Promise<void> }> {
  const app = new App({
    token: options.botToken,
    appToken: options.appToken,
    socketMode: true,
    logLevel: LogLevel.INFO,
  });
  const surface = createSlackSurface({
    foreman: options.foreman,
    slack: webClientSlackApi(app.client),
    factoryChannel: options.factoryChannel,
  });
  attachSlackSurface(app, surface);
  await app.start();
  return {
    async stop() {
      surface.stop();
      await app.stop();
    },
  };
}
