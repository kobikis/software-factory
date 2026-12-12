import { describe, expect, it } from "vitest";
import { telegramUiUrl } from "./telegram";

describe("the address an Order-blocked notice links to", () => {
  it("is FACTORY_UI_URL when the env file sets it, else this Mac's UI on its port", () => {
    expect(telegramUiUrl({ FACTORY_UI_URL: " https://factory.tail1234.ts.net ", FACTORY_PORT: "3200" })).toBe("https://factory.tail1234.ts.net");
    expect(telegramUiUrl({ FACTORY_PORT: "3200" })).toBe("http://localhost:3200");
    expect(telegramUiUrl({})).toBe("http://localhost:3000");
  });
});
