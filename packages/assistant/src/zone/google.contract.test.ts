import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { startGateway } from "../gateway/gateway.ts";
import { gatewayEndpoints, GoogleConnectors, readOnlyFetch, type FetchFn } from "./google-connectors.ts";

// Off by default: it reads a real Google account with the Assistant's own read-only token, through a credential gateway that holds it.
//   SF_GOOGLE_CONNECTORS_CONTRACT=1 ASSISTANT_GOOGLE_CLIENT_ID=… ASSISTANT_GOOGLE_CLIENT_SECRET=… ASSISTANT_GOOGLE_REFRESH_TOKEN=… \
//     npx vitest run packages/assistant/src/zone/google.contract.test.ts
const enabled = process.env.SF_GOOGLE_CONNECTORS_CONTRACT === "1";

describe.runIf(enabled)("the Assistant's connectors against real Google", () => {
  it("reads mail, calendar and Drive with a read-only token held by the gateway", { timeout: 60_000 }, async () => {
    const key = randomBytes(32).toString("base64url");
    const gateway = await startGateway({
      key,
      google: {
        clientId: process.env.ASSISTANT_GOOGLE_CLIENT_ID ?? "",
        clientSecret: process.env.ASSISTANT_GOOGLE_CLIENT_SECRET ?? "",
        refreshToken: process.env.ASSISTANT_GOOGLE_REFRESH_TOKEN ?? "",
      },
    });
    try {
      const endpoints = gatewayEndpoints(`http://127.0.0.1:${gateway.port}`);
      const connectors = new GoogleConnectors({ key, fetch: readOnlyFetch(globalThis.fetch as FetchFn, endpoints), endpoints });
      const now = Date.now();

      const mail = await connectors.mail.search({ limit: 3 });
      const events = await connectors.calendar.events({ from: new Date(now).toISOString(), to: new Date(now + 7 * 86_400_000).toISOString() });
      const files = await connectors.drive.search({ limit: 3 });

      expect(Array.isArray(mail) && Array.isArray(events) && Array.isArray(files)).toBe(true);
      for (const message of mail) expect(message.id).not.toBe("");
    } finally {
      await gateway.close();
    }
  });
});
