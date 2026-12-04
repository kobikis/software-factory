import { describe, expect, it } from "vitest";
import { reconnectDelayMs, statusAfterDrop } from "./live-connection";

describe("reconnecting the live event stream", () => {
  it("backs off, doubling from one second up to thirty", () => {
    expect([1, 2, 3, 4, 5, 6, 7, 20].map(reconnectDelayMs)).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000, 30_000, 30_000]);
  });

  it("says Reconnecting… while the browser is online and the drops are few", () => {
    expect(statusAfterDrop({ failures: 1, online: true })).toBe("Reconnecting…");
    expect(statusAfterDrop({ failures: 4, online: true })).toBe("Reconnecting…");
  });

  it("says Offline when the browser is offline, or after five drops in a row", () => {
    expect(statusAfterDrop({ failures: 1, online: false })).toBe("Offline");
    expect(statusAfterDrop({ failures: 5, online: true })).toBe("Offline");
  });
});
