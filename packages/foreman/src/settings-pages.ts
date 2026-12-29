import type { ConnectionName } from "./connections.ts";

/**
 * The factory UI's Settings pages: the factory's own, and General (Slack,
 * Appearance). Every Surface that points the owner at a setting names the
 * page from here.
 */
export const SETTINGS_PAGES = {
  factory: { path: "/settings/factory", title: "Factory settings" },
  general: { path: "/settings", title: "General settings" },
} as const satisfies Record<string, { readonly path: string; readonly title: string }>;

export type SettingsPageName = keyof typeof SETTINGS_PAGES;

/** The Settings page each connection's card is on: Claude for the factory and Codex on Factory settings, Slack on General. */
export const CONNECTION_SETTINGS_PAGES: Readonly<Record<ConnectionName, SettingsPageName>> = {
  "factory-claude": "factory",
  codex: "factory",
  slack: "general",
};
