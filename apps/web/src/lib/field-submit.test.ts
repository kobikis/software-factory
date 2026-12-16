import type { KeyboardEvent } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { submitOnEnter } from "./field-submit";

/** A text box with "Hello world" typed and the cursor after "Hello", in a form that counts its submits. */
function textBox() {
  const form = { submits: 0, requestSubmit() { this.submits += 1; } };
  const box = {
    value: "Hello world",
    selectionStart: 5,
    selectionEnd: 5,
    form,
    inputs: 0,
    setRangeText(text: string, start: number, end: number) {
      this.value = this.value.slice(0, start) + text + this.value.slice(end);
      this.selectionStart = this.selectionEnd = start + text.length;
    },
    dispatchEvent(event: Event) {
      if (event.type === "input") this.inputs += 1;
      return true;
    },
  };
  return box;
}

type Keys = { key?: string; shiftKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean; isComposing?: boolean };

/** Presses a key in `box`, as React would hand it to onKeyDown; says whether the browser's own handling was stopped. */
function press(box: ReturnType<typeof textBox>, { key = "Enter", isComposing = false, ...modifiers }: Keys = {}): { prevented: boolean } {
  let prevented = false;
  const event = {
    key,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    ...modifiers,
    nativeEvent: { isComposing },
    currentTarget: box,
    preventDefault: () => {
      prevented = true;
    },
  };
  submitOnEnter(event as unknown as KeyboardEvent<HTMLTextAreaElement>);
  return { prevented };
}

describe("a text box's keys, as in the Assistant chat", () => {
  // No browser here: no execCommand, so a new line goes in the way a browser without it would.
  beforeEach(() => vi.stubGlobal("document", {}));
  afterEach(() => vi.unstubAllGlobals());

  it("sends the form on ↵, instead of adding a line", () => {
    const box = textBox();
    expect(press(box)).toEqual({ prevented: true });
    expect(box.form.submits).toBe(1);
    expect(box.value).toBe("Hello world");
  });

  it("leaves ⇧↵ to the browser, which adds a line, and sends nothing", () => {
    const box = textBox();
    expect(press(box, { shiftKey: true })).toEqual({ prevented: false });
    expect(box.form.submits).toBe(0);
  });

  it.each([
    ["Ctrl+↵", { ctrlKey: true }],
    ["⌘↵", { metaKey: true }],
    ["⌥↵", { altKey: true }],
  ])("adds a line at the cursor on %s, which the browser wouldn't, and sends nothing", (_, modifiers) => {
    const box = textBox();
    expect(press(box, modifiers)).toEqual({ prevented: true });
    expect(box.value).toBe("Hello\n world");
    expect(box.selectionStart).toBe(6);
    expect(box.inputs).toBe(1);
    expect(box.form.submits).toBe(0);
  });

  it("replaces the selection with the new line, as typing would", () => {
    const box = textBox();
    box.selectionEnd = 6;
    press(box, { ctrlKey: true });
    expect(box.value).toBe("Hello\nworld");
  });

  it("leaves ↵ to an input method still composing, which confirms the composition, and sends nothing", () => {
    const box = textBox();
    expect(press(box, { isComposing: true })).toEqual({ prevented: false });
    expect(box.form.submits).toBe(0);
  });

  it("ignores every other key", () => {
    const box = textBox();
    expect(press(box, { key: "a" })).toEqual({ prevented: false });
    expect(press(box, { key: "Escape" })).toEqual({ prevented: false });
    expect(box.form.submits).toBe(0);
  });
});
