import { expect, it } from "vite-plus/test";
import { autoNoteTitle, isEmptyNote, noteDisplayTitle } from "@/notes/title";

it.each([
  ["Hello there\n\nSecond paragraph\n", "Hello there"],
  ["First line\\\nsecond line\n", "First line"],
  ["# **Plan** for [Monday](https://example.com)\n", "Plan for Monday"],
  ["- [ ] Buy milk\n- [ ] Call\n", "Buy milk"],
  ["***\n\n> Quote\n", "Quote"],
  ["```js\n\nconst a = 1;\n```\n", "const a = 1;"],
  ["1\\. not a list, 2 \\* 3\n", "1. not a list, 2 * 3"],
  ["&#x20;\n", ""],
  ["-\n", ""],
  ["", ""],
  [null, ""],
])("makes a title from %j", (content, title) => {
  expect(autoNoteTitle(content)).toBe(title);
});

it("shortens a long line without splitting a character", () => {
  expect(autoNoteTitle("🌻".repeat(2000))).toBe(`${"🌻".repeat(80)}…`);
});

it("prefers the title that the user gave", () => {
  expect(noteDisplayTitle({ title: "Mine", content: "Text" })).toBe("Mine");
  expect(noteDisplayTitle({ title: " ", content: "Text" })).toBe("Text");
});

it.each([
  ["", true],
  ["&#x20;\n", true],
  ["#\n", true],
  ["-\n", true],
  ["**&#x20;**\n", true],
  ["\\\n&#x20;\n", true],
  [`${"***\n\n".repeat(400)}Text\n`, false],
  ["Text\n", false],
])("knows if %j has nothing in it", (content, empty) => {
  expect(isEmptyNote({ title: " ", icon: null, content })).toBe(empty);
});
