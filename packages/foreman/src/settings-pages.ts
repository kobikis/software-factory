import type { ConnectionName } from "./connections.ts";

/**
 * The factory UI's three Settings pages: the factory's own, the Assistant's
 * own, and General, which both share (Slack, Telegram, Appearance). Every
 * Surface that points the owner at a setting names the page from here.
 */
export const SETTINGS_PAGES = {
  factory: { path: "/settings/factory", title: "Factory settings" },
  assistant: { path: "/settings/assistant", title: "Assistant settings" },
  general: { path: "/settings", title: "General settings" },
} as const satisfies Record<string, { readonly path: string; readonly title: string }>;

export type SettingsPageName = keyof typeof SETTINGS_PAGES;

/** The Settings page each connection's card is on: each side's own, and the chat Surfaces both share on General. */
export const CONNECTION_SETTINGS_PAGES: Readonly<Record<ConnectionName, SettingsPageName>> = {
  "factory-claude": "factory",
  "google-assistant": "assistant",
  "github-assistant": "assistant",
  "assistant-model": "assistant",
  slack: "general",
  telegram: "general",
};
