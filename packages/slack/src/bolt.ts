import { App, LogLevel, type BlockAction, type ButtonAction } from "@slack/bolt";
import type { StateStore, SurfaceForeman } from "@software-factory/foreman";
import {
  ANSWER_ACTION,
  ANSWER_INPUT,
  ANSWER_MODAL,
  APPROVE_ACTION,
  REJECT_ACTION,
  REJECT_BACK_TO,
  REJECT_COMMENT,
  REJECT_MODAL,
  RESOLVE_CONFLICT_ACTION,
  REWRITE_ACTION,
  REWRITE_MODAL,
  REWRITE_REQUEST,
  REWRITE_TARGET_REPO,
} from "./render.ts";
import { REMEMBER_NO_ACTION, REMEMBER_YES_ACTION } from "./remember-proposals.ts";
import { SKILL_OFFER_NO_ACTION, SKILL_OFFER_YES_ACTION } from "./skill-offers.ts";
import { LIST_DELETE_NO_ACTION, LIST_DELETE_YES_ACTION, LIST_TICK_ACTION } from "./render-lists.ts";
import { TODO_DONE_ACTION, TODO_NEXT_WEEK_ACTION, TODO_TOMORROW_ACTION } from "./render-todos.ts";
import { webClientSlackApi } from "./slack-api.ts";
import { createSlackSurface, type MessageEvent, type SlackSurface, type SlackSurfaceOptions } from "./slack-surface.ts";

/** Routes the Bolt events the Slack Surface understands to it. */
export function attachSlackSurface(app: App, surface: SlackSurface): void {
  app.event("app_mention", async ({ event }) => {
    await surface.onAppMention(event);
  });
  app.message(async ({ message, context }) => {
    // Every message subtype is a variant of this shape; the Surface ignores the ones it doesn't handle.
    await surface.onMessage(message as MessageEvent, context.botUserId);
  });
  app.action<BlockAction<ButtonAction>>(
    { type: "block_actions", action_id: new RegExp(`^(${APPROVE_ACTION}|${REJECT_ACTION}|${ANSWER_ACTION}|${REWRITE_ACTION}|${RESOLVE_CONFLICT_ACTION}|${TODO_DONE_ACTION}|${TODO_TOMORROW_ACTION}|${TODO_NEXT_WEEK_ACTION}|${REMEMBER_YES_ACTION}|${REMEMBER_NO_ACTION}|${SKILL_OFFER_YES_ACTION}|${SKILL_OFFER_NO_ACTION}|${LIST_TICK_ACTION}|${LIST_DELETE_YES_ACTION}|${LIST_DELETE_NO_ACTION})$`) },
    async ({ ack, action, body }) => {
      // Slack wants an ack within 3 s; the Foreman's answer arrives as an event.
      await ack();
      await surface.onButtonClick({
        actionId: action.action_id,
        value: action.value ?? "",
        triggerId: body.trigger_id,
        channel: body.channel?.id ?? body.container?.channel_id,
        threadTs: body.message?.thread_ts ?? body.message?.ts,
        messageTs: body.message?.ts,
        userId: body.user?.id,
      });
    },
  );
  app.view(REJECT_MODAL, async ({ ack, view, body }) => {
    await ack();
    const backTo = view.state.values[REJECT_BACK_TO]?.[REJECT_BACK_TO]?.selected_option?.value;
    await surface.onRejectSubmitted({
      userId: body.user?.id,
      privateMetadata: view.private_metadata,
      comment: view.state.values[REJECT_COMMENT]?.[REJECT_COMMENT]?.value ?? "",
      ...(backTo && { backTo }),
    });
  });
  app.view(ANSWER_MODAL, async ({ ack, view, body }) => {
    await ack();
    await surface.onAnswerSubmitted({
      userId: body.user?.id,
      privateMetadata: view.private_metadata,
      answer: view.state.values[ANSWER_INPUT]?.[ANSWER_INPUT]?.value ?? "",
    });
  });
  app.view(REWRITE_MODAL, async ({ ack, view, body }) => {
    await ack();
    await surface.onRewriteSubmitted({
      userId: body.user?.id,
      privateMetadata: view.private_metadata,
      request: view.state.values[REWRITE_REQUEST]?.[REWRITE_REQUEST]?.value ?? "",
      targetRepo: view.state.values[REWRITE_TARGET_REPO]?.[REWRITE_TARGET_REPO]?.value ?? "",
    });
  });
}

export interface SocketModeOptions {
  readonly foreman: SurfaceForeman;
  /** `xoxb-…` bot token. */
  readonly botToken: string;
  /** `xapp-…` app-level token with `connections:write`. */
  readonly appToken: string;
  /** Channel id where Orders started on another Surface get their thread. */
  readonly factoryChannel: string;
  /** Where the Surface keeps which message shows each open Inbox item, across restarts. */
  readonly messageStore?: StateStore;
  /** The factory UI's address, for links such as the Settings page. */
  readonly uiUrl?: string;
  /** The owner's Slack user id, read at every message; with none, Slack refuses requests and changes. */
  readonly owner: () => string | undefined;
  /** Judges a `claim <code>` sent to the bot (see SlackSurfaceOptions). */
  readonly claimOwnership?: NonNullable<SlackSurfaceOptions["claimOwnership"]>;
  /** How the factory runs its agents since it started, for the `settings` reply. */
  readonly runningAgents?: NonNullable<SlackSurfaceOptions["runningAgents"]>;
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
    owner: options.owner,
    ...(options.claimOwnership !== undefined && { claimOwnership: options.claimOwnership }),
    ...(options.runningAgents !== undefined && { runningAgents: options.runningAgents }),
    ...(options.messageStore !== undefined && { messageStore: options.messageStore }),
    ...(options.uiUrl !== undefined && { uiUrl: options.uiUrl }),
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
