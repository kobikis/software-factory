import { describe, expect, it } from "vitest";
import { orderTab } from "./order-tabs";

describe("the Order page's tab", () => {
  it("is the one the URL names", () => {
    expect(orderTab("runs", "Grilling")).toBe("runs");
    expect(orderTab("evidence", "Closed")).toBe("evidence");
  });

  it("otherwise follows the phase: the conversation until Building, the Tickets while building, the evidence while verifying", () => {
    expect(orderTab(null, "Intake")).toBe("overview");
    expect(orderTab(null, "Grilling")).toBe("overview");
    expect(orderTab(null, "SpecGate")).toBe("overview");
    expect(orderTab(null, "Ticketing")).toBe("tickets");
    expect(orderTab(null, "Building")).toBe("tickets");
    expect(orderTab(null, "Paused")).toBe("tickets");
    expect(orderTab(null, "Verifying")).toBe("evidence");
    expect(orderTab(null, "MergeGate")).toBe("overview");
    expect(orderTab(null, "Closed")).toBe("overview");
    expect(orderTab("nonsense", "Building")).toBe("tickets");
  });
});
