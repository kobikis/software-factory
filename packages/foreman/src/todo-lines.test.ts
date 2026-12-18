import { describe, expect, it } from "vitest";
import { isTodoList, parseTodoLines, TODO_TEXT_LIMIT, TODOS_PER_ANSWER, todoWords } from "./todo-lines.ts";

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
