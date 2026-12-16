import { describe, expect, it } from "vitest";
import { assistantLaunchEnv } from "./assistant-launch-env";

describe("the env the Assistant and its gateway are launched from", () => {
  it("drops the retired Google for the Assistant's values (spec #225), which an old env file may still set", () => {
    const env = {
      ASSISTANT_RUNTIME: "canned",
      ASSISTANT_GOOGLE_CLIENT_ID: "client-id.apps.googleusercontent.com",
      ASSISTANT_GOOGLE_CLIENT_SECRET: ["GOCSPX-", "planted"].join(""),
      ASSISTANT_GOOGLE_REFRESH_TOKEN: ["1//", "planted-refresh"].join(""),
      ASSISTANT_GOOGLE_API_BASE: "http://127.0.0.1:9/api/fake-google/assistant",
      FACTORY_FAKE_GOOGLE_ASSISTANT: "1",
    };

    expect(assistantLaunchEnv(env)).toEqual({ ASSISTANT_RUNTIME: "canned", FACTORY_FAKE_GOOGLE_ASSISTANT: "1" });
  });
});
