import { createHmac } from "node:crypto";

/**
 * The owner's session cookie value: an HMAC of a fixed text keyed by
 * FACTORY_OWNER_TOKEN, so the cookie never holds the token itself. The web
 * UI's login sets it and checks it (apps/web owner-auth.ts), and
 * `npm run restart:drain` (packages/service) sends it to the local API: one
 * signer for both, exported by its own subpath so neither loads the Foreman.
 */
export function ownerSessionValue(token: string): string {
  return createHmac("sha256", token).update("software-factory owner session v1").digest("hex");
}
