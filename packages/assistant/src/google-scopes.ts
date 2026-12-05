/**
 * The Google scopes of the Assistant's own access (ADR-0004): the factory
 * asks Google for these when the owner connects Google for the Assistant,
 * and the Assistant checks its token carries no more on every refresh.
 *
 * This file imports nothing, so both sides can share it without either
 * reaching into the other.
 */

/** Read-only Gmail, Calendar and Drive: all the Assistant reads. */
export const GOOGLE_READ_ONLY_SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/calendar.readonly",
  "https://www.googleapis.com/auth/drive.readonly",
] as const;

/** Who the owner is, which the factory asks for to show the account: they read nothing of the owner's data. */
export const GOOGLE_IDENTITY_SCOPES = ["openid", "email", "https://www.googleapis.com/auth/userinfo.email"] as const;
