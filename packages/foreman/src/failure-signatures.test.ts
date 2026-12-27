import { describe, expect, it } from "vitest";
import { failureSignature } from "./failure-signatures.ts";
import type { RunView } from "./orders.ts";
import type { FinishCheck } from "./ports/index.ts";

const run = (finishCheck: FinishCheck) => ({ id: "run-4", ticketId: "34", finishCheck }) as unknown as RunView;

describe("a failed attempt's signature", () => {
  it("is the failing test ids of a last finish check that failed on the tests", () => {
    const check: FinishCheck = { outcome: "failed", command: "npm test", output: "FAIL src/checkout.test.ts > pays\n1 failed" };

    expect(failureSignature(run(check), "Tests still failing").kind).toBe("tests");
  });

  it("never reads Lint's output as failing test ids: it is the reason", () => {
    const check: FinishCheck = { outcome: "failed", lint: { outcome: "failed", command: "npm run lint", output: "FAIL src/checkout.test.ts > pays\n1 failed" } };

    expect(failureSignature(run(check), "Lint still failing after 2 continuations")).toEqual({ kind: "reason", subject: ["Lint still failing after 2 continuations"] });
  });
});
