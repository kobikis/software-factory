import { describe, expect, it } from "vitest";
import { dueDay, isTodoList, parseTodoLines, TODO_TEXT_LIMIT, TODOS_PER_ANSWER, todoWords } from "./todo-lines.ts";

describe("to-do lines in the Assistant's answer", () => {
  it("takes each <todo> line out of the answer, with its due date when it has one", () => {
    const parsed = parseTodoLines(
      ["Three things came in overnight.", '<todo due="2026-12-21">Reply to Dana about the offsite</todo>', "<todo>Pay the electricity bill</todo>", "That's all."].join("\n"),
    );

    expect(parsed.todos).toEqual([{ text: "Reply to Dana about the offsite", due: "2026-12-21" }, { text: "Pay the electricity bill" }]);
    expect(parsed.answer).toBe("Three things came in overnight.\nThat's all.");
  });

  it("leaves an answer with no to-dos as it was", () => {
    expect(parseTodoLines("Nothing to do today.\n\n- a list item")).toEqual({ answer: "Nothing to do today.\n\n- a list item", todos: [] });
  });

  it("keeps a to-do's text on one line, and cuts it at the limit", () => {
    const long = "x".repeat(TODO_TEXT_LIMIT + 50);
    const parsed = parseTodoLines(`<todo>  Call\n  the   bank  </todo>\n<todo>${long}</todo>`);

    expect(parsed.todos[0]).toEqual({ text: "Call the bank" });
    expect([...parsed.todos[1]!.text]).toHaveLength(TODO_TEXT_LIMIT);
    expect(parsed.todos[1]!.text.endsWith("…")).toBe(true);
  });

  it(`adds at most ${TODOS_PER_ANSWER} from one answer, and strips the rest too`, () => {
    const lines = Array.from({ length: 13 }, (_, index) => `<todo>Item ${index + 1}</todo>`).join("\n");
    const parsed = parseTodoLines(`Lots to do.\n${lines}`);

    expect(parsed.todos.map(({ text }) => text)).toEqual(Array.from({ length: TODOS_PER_ANSWER }, (_, index) => `Item ${index + 1}`));
    expect(parsed.answer).toBe("Lots to do.");
  });

  it("drops a to-do it can't read strictly, never guessing, and never shows its tag", () => {
    const parsed = parseTodoLines(
      [
        "Answer.",
        '<todo due="tomorrow">Vague date</todo>',
        '<todo due="2026-02-30">No such day</todo>',
        '<todo priority="high">Unknown attribute</todo>',
        "<todo>   </todo>",
        '<todo due="2026-12-24">Wrap the presents</todo>',
      ].join("\n"),
    );

    expect(parsed.todos).toEqual([{ text: "Wrap the presents", due: "2026-12-24" }]);
    expect(parsed.answer).toBe("Answer.");
  });

  it("keeps the words around a to-do written mid-sentence", () => {
    const parsed = parseTodoLines("Before <todo>Book the flight</todo> after.");

    expect(parsed).toEqual({ answer: "Before  after.", todos: [{ text: "Book the flight" }] });
  });
});

describe("the owner's todo words", () => {
  it("reads `todo <text>`, with an optional due date at the end", () => {
    expect(todoWords("todo Buy milk")).toEqual({ text: "Buy milk" });
    expect(todoWords("  TODO: pay rent due 2026-12-31")).toEqual({ text: "pay rent", due: "2026-12-31" });
    expect(todoWords("/todo@factory_bot call mum")).toEqual({ text: "call mum" });
    expect(todoWords("todo")).toEqual({ text: "" });
  });

  it("takes plain day words at the end as when it's due, in any case (#270)", () => {
    expect(todoWords("todo call the bank friday")).toEqual({ text: "call the bank", due: "friday" });
    expect(todoWords("todo Call the bank FRIDAY")).toEqual({ text: "Call the bank", due: "friday" });
    expect(todoWords("todo pay rent today")).toEqual({ text: "pay rent", due: "today" });
    expect(todoWords("todo pay rent Tomorrow")).toEqual({ text: "pay rent", due: "tomorrow" });
    expect(todoWords("todo book the dentist on tue")).toEqual({ text: "book the dentist", due: "tue" });
    expect(todoWords("todo send the report by Monday")).toEqual({ text: "send the report", due: "monday" });
    expect(todoWords("todo renew the passport next week")).toEqual({ text: "renew the passport", due: "next week" });
    expect(todoWords("todo renew the passport by next  week")).toEqual({ text: "renew the passport", due: "next week" });
    expect(todoWords("todo buy a gift due 25 dec")).toEqual({ text: "buy a gift", due: "25 dec" });
    expect(todoWords("todo buy a gift due Dec 25th")).toEqual({ text: "buy a gift", due: "dec 25" });
    expect(todoWords("todo file taxes due 3 April")).toEqual({ text: "file taxes", due: "3 april" });
    expect(todoWords("todo call mum sunday.")).toEqual({ text: "call mum", due: "sunday" });
  });

  it("reads day words only at the end, and only with words left before them", () => {
    expect(todoWords("todo friday")).toEqual({ text: "friday" });
    expect(todoWords("todo by friday")).toEqual({ text: "by friday" });
    expect(todoWords("todo next week")).toEqual({ text: "next week" });
    expect(todoWords("todo due 25 dec")).toEqual({ text: "due 25 dec" });
    expect(todoWords("todo tell Dana about friday's demo")).toEqual({ text: "tell Dana about friday's demo" });
    expect(todoWords("todo friday call the bank")).toEqual({ text: "friday call the bank" });
    expect(todoWords("todo plan the weekday")).toEqual({ text: "plan the weekday" });
    expect(todoWords("todo buy 25 dec")).toEqual({ text: "buy 25 dec" });
    expect(todoWords("todo buy a gift due 25 decembers")).toEqual({ text: "buy a gift due 25 decembers" });
  });

  it("reads sun, sat and wed, which are words too, as days only after on, by or due", () => {
    expect(todoWords("todo put the laundry out in the sun")).toEqual({ text: "put the laundry out in the sun" });
    expect(todoWords("todo see where the cat sat")).toEqual({ text: "see where the cat sat" });
    expect(todoWords("todo send a card to the newly wed")).toEqual({ text: "send a card to the newly wed" });
    expect(todoWords("todo call mum on sun")).toEqual({ text: "call mum", due: "sun" });
    expect(todoWords("todo finish the deck by Sat")).toEqual({ text: "finish the deck", due: "sat" });
    expect(todoWords("todo pay the plumber due wed")).toEqual({ text: "pay the plumber", due: "wed" });
    expect(todoWords("todo call mum Sunday")).toEqual({ text: "call mum", due: "sunday" });
    expect(todoWords("todo call mum fri")).toEqual({ text: "call mum", due: "fri" });
  });

  it("isn't fooled by other words that start the same", () => {
    expect(todoWords("todos")).toBeUndefined();
    expect(todoWords("todoist sync")).toBeUndefined();
    expect(todoWords("what's on my todo list?")).toBeUndefined();
    expect(isTodoList("todos")).toBe(true);
    expect(isTodoList("/todos")).toBe(true);
    expect(isTodoList("todo list")).toBe(true);
    expect(isTodoList("todo buy milk")).toBe(false);
  });
});

describe("the day a to-do's words name (#270)", () => {
  // Friday 18 December 2026.
  const today = "2026-12-18";

  it("reads today, tomorrow and next week as Snooze does: the Monday after today", () => {
    expect(dueDay("today", today)).toBe("2026-12-18");
    expect(dueDay("Tomorrow", today)).toBe("2026-12-19");
    expect(dueDay("next week", today)).toBe("2026-12-21");
    expect(dueDay("next week", "2026-12-21")).toBe("2026-12-28");
    expect(dueDay("tomorrow", "2026-12-31")).toBe("2027-01-01");
  });

  it("reads a weekday as the next such day after today, today's own a week on", () => {
    expect(dueDay("saturday", today)).toBe("2026-12-19");
    expect(dueDay("mon", today)).toBe("2026-12-21");
    expect(dueDay("Thursday", today)).toBe("2026-12-24");
    expect(dueDay("fri", today)).toBe("2026-12-25");
    expect(dueDay("friday", today)).toBe("2026-12-25");
  });

  it("reads a day and month as this year's, or next year's once it has passed", () => {
    expect(dueDay("25 dec", today)).toBe("2026-12-25");
    expect(dueDay("dec 25", today)).toBe("2026-12-25");
    expect(dueDay("18 december", today)).toBe("2026-12-18");
    expect(dueDay("17 dec", today)).toBe("2027-12-17");
    expect(dueDay("jan 2nd", today)).toBe("2027-01-02");
    expect(dueDay("2026-12-31", today)).toBe("2026-12-31");
  });

  it("names no day for anything else, or a date that isn't one", () => {
    expect(dueDay("31 feb", today)).toBeUndefined();
    expect(dueDay("29 feb", today)).toBeUndefined();
    expect(dueDay("2026-02-30", today)).toBeUndefined();
    expect(dueDay("someday", today)).toBeUndefined();
    expect(dueDay("", today)).toBeUndefined();
  });
});
