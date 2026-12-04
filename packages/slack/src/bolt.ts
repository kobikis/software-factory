import type { App } from "@slack/bolt";
import type { SlackSurface } from "./slack-surface.ts";

/** Routes the Bolt events the Slack Surface understands to it. */
export function attachSlackSurface(app: App, surface: SlackSurface): void {
  app.event("app_mention", async ({ event }) => {
    await surface.onAppMention(event);
  });
}
