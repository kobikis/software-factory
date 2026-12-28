import { describe, expect, it } from "vitest";
import type { OrderView, TicketView } from "./index.ts";
import { capEstimate, capEstimateText, orderCapEstimate, ticketsCap } from "./cap-estimate.ts";

const REPO = "kobikis/turncall";

let nextId = 0;
function order(fields: Partial<OrderView> = {}): OrderView {
  nextId += 1;
  return {
    id: `order-${nextId}`,
    request: `Request ${nextId}`,
    targetRepo: REPO,
    targetRepos: [fields.targetRepo ?? REPO],
    phase: "Closed",
    createdAt: "2026-12-01T10:00:00.000Z",
    conversation: [],
    awaitingAnswer: false,
    runs: [],
    tickets: [],
    cost: { total: { inputTokens: 0, outputTokens: 0, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, estimatedUsd: 0 }, byRole: [] },
    costCapUsd: 20,
    ...fields,
  };
}

function ticket(state: TicketView["state"], targetRepo = REPO): TicketView {
  nextId += 1;
  const commits = state === "Done" ? { commits: [{ sha: `sha-${nextId}`, subject: "Do it" }] } : {};
  return { id: `${nextId}`, targetRepo, title: "A Ticket", roles: ["backend"], blockedBy: [], state, ...commits };
}

/** A Ticket the owner closed on the tracker without any work landing: Done, with no commits. */
function closedWithoutWork(targetRepo = REPO): TicketView {
  const { commits: _none, ...rest } = ticket("Done", targetRepo);
  return rest;
}

/** A closed Order of the repo that landed `landed` Tickets for `usd` in all, closed on `day` of December. */
function closed(usd: number, landed: number, day: number, fields: Partial<OrderView> = {}): OrderView {
  const base = order({ tickets: [...Array.from({ length: landed }, () => ticket("Done")), ticket("Failed")], closedAt: `2026-12-${String(day).padStart(2, "0")}T12:00:00.000Z`, ...fields });
  return { ...base, cost: { ...base.cost, total: { ...base.cost.total, estimatedUsd: usd } } };
}

describe("the cap estimate at the spec Gate", () => {
  it("is the median cost per landed Ticket over the repo's last 5 closed Orders", () => {
    const orders = [
      closed(100, 1, 1), // the oldest of six: left out
      closed(46, 4, 2), // $11.50
      closed(30, 3, 3), // $10
      closed(9, 1, 4), // $9
      closed(40, 2, 5), // $20
      closed(24, 2, 6), // $12
    ];

    expect(capEstimate(orders, REPO, 20)).toEqual({ targetRepo: REPO, perLandedTicketUsd: 11.5, orders: 5, defaultCapUsd: 20 });
  });

  it("doesn't count a Ticket closed without work landing as landed", () => {
    const tickets = [ticket("Done"), ...Array.from({ length: 7 }, () => closedWithoutWork()), { ...closedWithoutWork(), commits: [] }];

    expect(capEstimate([closed(8.52, 1, 1, { tickets })], REPO, 20)).toMatchObject({ perLandedTicketUsd: 8.52, orders: 1 });
    expect(capEstimate([closed(8.52, 0, 1, { tickets: [closedWithoutWork()] })], REPO, 20)).toEqual({ targetRepo: REPO, orders: 0, defaultCapUsd: 20 });
  });

  it("averages the middle two of an even count", () => {
    expect(capEstimate([closed(10, 1, 1), closed(30, 2, 2)], REPO, 20)).toEqual({ targetRepo: REPO, perLandedTicketUsd: 12.5, orders: 2, defaultCapUsd: 20 });
  });

  it("counts only closed Orders of the same repo that landed a Ticket and spent something", () => {
    const orders = [
      closed(8, 1, 1),
      closed(500, 1, 2, { targetRepo: "kobikis/other" }),
      closed(500, 1, 3, { phase: "Abandoned" }),
      closed(500, 1, 4, { phase: "Building" }),
      closed(500, 0, 5),
      closed(0, 2, 6),
    ];

    expect(capEstimate(orders, REPO, 20)).toEqual({ targetRepo: REPO, perLandedTicketUsd: 8, orders: 1, defaultCapUsd: 20 });
  });

  it("takes an Order closed before its closing time was kept by when it was created", () => {
    const orders = [
      (({ closedAt: _closedAt, ...old }) => old)(closed(1, 1, 1, { createdAt: "2026-11-01T10:00:00.000Z" })),
      ...[2, 3, 4, 5, 6].map((day) => closed(10, 1, day)),
    ];

    expect(capEstimate(orders, REPO, 20).perLandedTicketUsd).toBe(10);
  });

  it("has no per-Ticket cost without history, so the Settings default cap applies", () => {
    expect(capEstimate([], REPO, 25)).toEqual({ targetRepo: REPO, orders: 0, defaultCapUsd: 25 });
  });

  it("says what it's based on", () => {
    expect(capEstimateText({ targetRepo: REPO, perLandedTicketUsd: 11.5, orders: 5, defaultCapUsd: 20 })).toBe(
      "Estimate: $11.50 per landed Ticket, the median over the last 5 closed Orders of kobikis/turncall. Without a cap of your own, the cap becomes 1.5 × the Ticket count × $11.50 when the Tickets are cut.",
    );
    expect(capEstimateText({ targetRepo: REPO, perLandedTicketUsd: 8, orders: 1, defaultCapUsd: 20 })).toContain("over the last closed Order of kobikis/turncall");
    expect(capEstimateText({ targetRepo: REPO, orders: 0, defaultCapUsd: 20 })).toBe(
      "Estimate: none yet, kobikis/turncall has no closed Order that landed a Ticket. Without a cap of your own, the Settings default cap of $20.00 applies.",
    );
  });
});

const WEB = "kobikis/turncall-web";
const usdCost = (estimatedUsd: number) => ({ inputTokens: 0, outputTokens: 0, cacheCreationInputTokens: 0, cacheReadInputTokens: 0, estimatedUsd });

/** A closed Order of REPO and WEB: what each repo's Runs spent, what the whole Order's Runs spent, and the Tickets each landed. */
function closedMultiRepo(spent: { repo: number; web: number; orderWide: number }, landed: { repo: number; web: number }, day: number): OrderView {
  const total = spent.repo + spent.web + spent.orderWide;
  return order({
    targetRepos: [REPO, WEB],
    closedAt: `2026-12-${String(day).padStart(2, "0")}T12:00:00.000Z`,
    tickets: [
      ...Array.from({ length: landed.repo }, () => ticket("Done")),
      ...Array.from({ length: landed.web }, () => ticket("Done", WEB)),
      ticket("Failed", WEB),
    ],
    cost: {
      total: usdCost(total),
      byRole: [],
      byRepo: [
        { targetRepo: REPO, cost: usdCost(spent.repo) },
        { targetRepo: WEB, cost: usdCost(spent.web) },
      ],
      orderWide: usdCost(spent.orderWide),
    },
  });
}

describe("each repo's share of a multi-repo Order", () => {
  it("is what its Runs spent plus the whole Order's Runs split by the Tickets each repo landed", () => {
    // REPO: ($4 + $4 × 2 of 4 landed) / 2 = $3; WEB: ($2 + $4 × 2 of 4) / 2 = $2.
    const orders = [closedMultiRepo({ repo: 4, web: 2, orderWide: 4 }, { repo: 2, web: 2 }, 1)];

    expect(capEstimate(orders, REPO, 20)).toEqual({ targetRepo: REPO, perLandedTicketUsd: 3, orders: 1, defaultCapUsd: 20 });
    expect(capEstimate(orders, WEB, 20)).toEqual({ targetRepo: WEB, perLandedTicketUsd: 2, orders: 1, defaultCapUsd: 20 });
  });

  it("counts toward the median with the repo's own Orders", () => {
    const orders = [closed(9, 1, 1, { targetRepo: WEB, targetRepos: [WEB], tickets: [ticket("Done", WEB)] }), closedMultiRepo({ repo: 1, web: 3, orderWide: 0 }, { repo: 1, web: 1 }, 2)];

    expect(capEstimate(orders, WEB, 20)).toEqual({ targetRepo: WEB, perLandedTicketUsd: 6, orders: 2, defaultCapUsd: 20 });
  });

  it("says nothing about a repo that landed no Ticket in it", () => {
    const orders = [closedMultiRepo({ repo: 5, web: 1, orderWide: 1 }, { repo: 1, web: 0 }, 1)];

    expect(capEstimate(orders, WEB, 20)).toEqual({ targetRepo: WEB, orders: 0, defaultCapUsd: 20 });
    expect(capEstimate(orders, REPO, 20).perLandedTicketUsd).toBe(6);
  });
});

describe("a multi-repo Order's estimate", () => {
  it("has each repo's own, first repo first", () => {
    const orders = [closed(2, 1, 1), closed(9, 3, 2, { targetRepo: WEB, targetRepos: [WEB], tickets: [ticket("Done", WEB), ticket("Done", WEB), ticket("Done", WEB)] })];

    expect(orderCapEstimate(orders, [REPO, WEB], 20)).toEqual({
      targetRepo: REPO,
      perLandedTicketUsd: 2,
      orders: 1,
      defaultCapUsd: 20,
      byRepo: [
        { targetRepo: REPO, perLandedTicketUsd: 2, orders: 1 },
        { targetRepo: WEB, perLandedTicketUsd: 3, orders: 1 },
      ],
    });
    expect(orderCapEstimate(orders, [REPO], 20)).toEqual(capEstimate(orders, REPO, 20));
  });

  it("says what each repo's is based on, and that the cap is their sum", () => {
    expect(
      capEstimateText({
        targetRepo: REPO,
        perLandedTicketUsd: 2,
        orders: 1,
        defaultCapUsd: 20,
        byRepo: [
          { targetRepo: REPO, perLandedTicketUsd: 2, orders: 1 },
          { targetRepo: WEB, perLandedTicketUsd: 3, orders: 4 },
        ],
      }),
    ).toBe(
      "Estimate: $2.00 per landed Ticket for kobikis/turncall (the median over the last closed Order of it) and $3.00 per landed Ticket for kobikis/turncall-web (the median over the last 4 closed Orders of it). Without a cap of your own, the cap becomes the sum over the repos of 1.5 × that repo's Ticket count × its cost per landed Ticket when the Tickets are cut.",
    );
  });

  it("says which repos have no history, so the default cap applies", () => {
    expect(
      capEstimateText({
        targetRepo: REPO,
        perLandedTicketUsd: 2,
        orders: 1,
        defaultCapUsd: 20,
        byRepo: [
          { targetRepo: REPO, perLandedTicketUsd: 2, orders: 1 },
          { targetRepo: WEB, orders: 0 },
        ],
      }),
    ).toBe(
      "Estimate: none yet, kobikis/turncall-web has no closed Order that landed a Ticket. Without a cap of your own, the Settings default cap of $20.00 applies.",
    );
  });
});

describe("the cap set when the Tickets are cut", () => {
  it("is 1.5 × the Ticket count × the cost per landed Ticket, rounded up to the cent", () => {
    expect(ticketsCap(11.5, 7)).toBe(120.75);
    expect(ticketsCap(1 / 3, 1)).toBe(0.5);
    expect(ticketsCap(0.333, 2)).toBe(1);
  });
});
