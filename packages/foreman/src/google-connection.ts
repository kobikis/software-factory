/**
 * The words and links of Google for the Assistant's card on the Connections
 * page (README "Connections"): the one-time client setup in Google Cloud,
 * the permissions the factory asks for, and what came of a Connect Google.
 */

/** What came of the owner's Connect Google, as one word: it goes back to the page in its URL. */
export const GOOGLE_CONNECT_OUTCOMES = ["connected", "denied", "extra-scope", "missing-scope", "no-refresh-token", "expired", "failed"] as const;

export type GoogleConnectOutcome = (typeof GOOGLE_CONNECT_OUTCOMES)[number];

export function isGoogleConnectOutcome(value: unknown): value is GoogleConnectOutcome {
  return (GOOGLE_CONNECT_OUTCOMES as readonly unknown[]).includes(value);
}

/** What the owner grants, in words, as Google's consent screen asks for it. */
export const GOOGLE_ASSISTANT_PERMISSIONS = ["Read Gmail", "Read Calendar", "Read Drive", "See your email address"] as const;

function listed(items: readonly string[]): string {
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`;
}

/**
 * The owner's words for an outcome. `names` are the account for `connected`,
 * the scopes beyond reading for `extra-scope`, and the products left out for
 * `missing-scope`. None of them is a secret.
 */
export function googleConnectMessage(outcome: GoogleConnectOutcome, names: readonly string[] = []): string {
  switch (outcome) {
    case "connected":
      return `Connected. The Assistant restarted and reads ${names[0] === undefined ? "your" : `${names[0]}'s`} Gmail, Calendar and Drive, read-only.`;
    case "extra-scope":
      return `Google granted more than read-only access${names.length > 0 ? ` (${names.join(", ")})` : ""}, so the factory refused the grant and revoked it with Google. Remove that access for the client at myaccount.google.com/permissions, then connect again.`;
    case "missing-scope":
      return `Google didn't grant read-only access to ${names.length > 0 ? listed(names) : "everything the Assistant reads"}. Connect again and tick every box on Google's consent screen.`;
    case "denied":
      return "You cancelled on Google's consent screen, so nothing changed.";
    case "no-refresh-token":
      return "Google gave no refresh token, so the Assistant couldn't keep its access. Connect again.";
    case "expired":
      return "That sign-in with Google had expired or was used already. Press Connect Google again.";
    case "failed":
      return "Google's answer didn't check out, so the factory kept nothing. Try again; the server log says why.";
  }
}

/** The Google Cloud pages for the one-time setup of the owner's own Desktop app client, in order. */
export const GOOGLE_SETUP_LINKS = {
  newProject: "https://console.cloud.google.com/projectcreate",
  enableApis: "https://console.cloud.google.com/flows/enableapi?apiid=gmail.googleapis.com,calendar-json.googleapis.com,drive.googleapis.com",
  consentScreen: "https://console.cloud.google.com/auth/overview",
  audience: "https://console.cloud.google.com/auth/audience",
  newClient: "https://console.cloud.google.com/auth/clients/create",
  permissions: "https://myaccount.google.com/permissions",
} as const;
