import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isSlackUserId, SLACK_APP_MANIFEST, slackAppIdFromToken, slackAppInstallUrl, slackAppSettingsUrl, slackManifestJson, slackNewAppUrl } from "./slack-app.ts";

describe("the factory's Slack app", () => {
  it("asks for the scopes the Surface needs, including the channel list's, the owner's name and files:read", () => {
    expect(SLACK_APP_MANIFEST.oauth_config.scopes.bot).toEqual([
      "app_mentions:read",
      "chat:write",
      "channels:history",
      "groups:history",
      "im:history",
      "channels:read",
      "groups:read",
      "users:read",
      "files:read",
    ]);
    expect(SLACK_APP_MANIFEST.settings.socket_mode_enabled).toBe(true);
  });

  it("matches its copy in the reference docs", () => {
    const reference = readFileSync(new URL("../../../docs/reference.md", import.meta.url), "utf8");
    const scopes = /^\s*bot: \[([^\]]*)\]/m.exec(reference)?.[1]?.split(",").map((scope) => scope.trim());

    expect(scopes).toEqual([...SLACK_APP_MANIFEST.oauth_config.scopes.bot]);
  });

  it("opens Slack's new-app page with the manifest filled in", () => {
    const url = new URL(slackNewAppUrl());

    expect(`${url.origin}${url.pathname}`).toBe("https://api.slack.com/apps");
    expect(url.searchParams.get("new_app")).toBe("1");
    expect(JSON.parse(url.searchParams.get("manifest_json")!)).toEqual(JSON.parse(slackManifestJson()));
  });

  it("reads the app's id from its app-level token, for links to its settings and install page", () => {
    expect(slackAppIdFromToken("xapp-1-A0123ABCD-4567890-abcdef")).toBe("A0123ABCD");
    expect(slackAppIdFromToken("xoxb-123")).toBeUndefined();
    expect(slackAppSettingsUrl("A0123ABCD")).toBe("https://api.slack.com/apps/A0123ABCD");
    expect(slackAppInstallUrl("A0123ABCD")).toBe("https://api.slack.com/apps/A0123ABCD/install-on-team");
    expect(slackAppInstallUrl(undefined)).toBe("https://api.slack.com/apps");
  });

  it("knows a Slack member id when it sees one, as Slack's Copy member ID gives it", () => {
    for (const id of ["U0123ABCD", "W012A3CDE", "UOWNER"]) expect(isSlackUserId(id)).toBe(true);
    for (const id of ["", "u0123abcd", "C0123ABCD", "B0123", "U0123 ABCD", "<@U0123ABCD>", "U", 42, undefined, `U${"A".repeat(40)}`]) {
      expect(isSlackUserId(id)).toBe(false);
    }
  });
});
