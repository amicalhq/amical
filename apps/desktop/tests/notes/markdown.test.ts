import { describe, expect, it } from "vite-plus/test";
import { editorStateToMarkdown } from "@/notes/markdown";
import { docOf, retype, textOf } from "../helpers/note-docs";
import { noteDocToMarkdown } from "@amical/note-doc";

const text = (value: string, format = 0) => ({
  type: "text",
  version: 1,
  text: value,
  format,
  style: "",
  mode: "normal",
  detail: 0,
});
const state = (...children: unknown[]) => ({
  root: {
    type: "root",
    version: 1,
    children,
    format: "",
    indent: 0,
    direction: null,
  },
});
const paragraph = (...children: unknown[]) => ({
  type: "paragraph",
  version: 1,
  children,
  format: "",
  indent: 0,
  direction: null,
});

const marksOf = (format: number) =>
  [
    [1, "bold"],
    [16, "code"],
    [2, "italic"],
    [4, "strike"],
  ]
    .filter(([bit]) => format & (bit as number))
    .map(([, name]) => name);

describe("text of the old editor as Markdown", () => {
  it.each([
    "# Heading\n\n## Second\n\n**bold** and *italic* and ~~strike~~\n",
    "3. three\n   - nested\n     1. deeper\n4. four\n",
    "- [x] done\n- [ ] waiting\n",
    "> quote\n>\n> second paragraph\n\n---\n",
    '[link](https://example.com/a\\(b\\) "title")\n',
    "你好 नमस्ते مرحبا שלום 👩🏽‍💻 café\n\nfirst  \nsecond\nsoft line\n",
    "````js\nconst a = `literal`;\n```\n  indented\n\n````\n",
    "a `` `code` `` and `  space  `\n",
  ])("the editor document keeps %s", (markdown) => {
    const saved = noteDocToMarkdown(docOf(markdown).state);
    expect(textOf(saved)).toEqual(textOf(markdown));
    expect(noteDocToMarkdown(retype(docOf(""), saved).state)).toBe(saved);
  });

  it.each([0, 1, 2, 3, 4, 16, 17, 23])(
    "preserves whitespace and punctuation in format %s",
    (format) => {
      const value = "  white * [space] ` < > &  ";
      const result = editorStateToMarkdown(
        state(paragraph(text(value, format))),
      );
      expect(textOf(result)).toEqual([{ text: value, marks: marksOf(format) }]);
    },
  );
  it("preserves repeated hard breaks, tabs, and code trailing newlines", () => {
    const value = state(
      paragraph(
        text(" leading\ttext "),
        { type: "linebreak", version: 1 },
        { type: "linebreak", version: 1 },
        text(" trailing "),
      ),
    );
    expect(
      textOf(editorStateToMarkdown(value)).map(({ text }) => text),
    ).toEqual([" leading\ttext ", "\n", "\n", " trailing "]);
    const code = "one\n\n";
    const output = editorStateToMarkdown(
      state({ type: "code", children: [text(code)] }),
    );
    expect(textOf(output)).toEqual([{ text: code, marks: [] }]);
  });

  it("merges fragmented runs without changing their formatting", () => {
    const converted = editorStateToMarkdown(
      state(
        paragraph(
          text("a", 1),
          text("b", 1),
          text(" c "),
          text("d", 3),
          text("e", 3),
        ),
      ),
    );
    expect(textOf(converted)).toEqual([
      { text: "ab", marks: ["bold"] },
      { text: " c ", marks: [] },
      { text: "de", marks: ["bold", "italic"] },
    ]);
  });

  it("escapes literal punctuation instead of interpreting it on reopen", () => {
    const literal =
      "# *stars* _italics_ [link](url) ~~strike~~ > quote ![image](x) &amp; <script>alert(1)</script> \\ `ticks`";
    const result = editorStateToMarkdown(state(paragraph(text(literal))));
    expect(textOf(result)).toEqual([{ text: literal, marks: [] }]);
  });

  it("refuses unknown nodes and malformed documents", () => {
    for (const source of [
      state({ type: "image", src: "original" }),
      {},
      state(paragraph({ type: "text" })),
    ]) {
      expect(() => editorStateToMarkdown(source)).toThrow();
    }
  });
  it("renders HTML as inert text and rejects active link schemes", () => {
    const source =
      "<script>alert(1)</script>\n\n[x](javascript:alert%281%29)\n";
    expect(textOf(source)).toEqual([
      { text: "<script>alert(1)</script>", marks: [] },
      { text: "[x](javascript:alert%281%29)", marks: [] },
    ]);
    expect(() =>
      editorStateToMarkdown(
        state(
          paragraph({
            type: "link",
            url: "javascript:alert(1)",
            children: [text("x")],
          }),
        ),
      ),
    ).toThrow();
  });
  it("does not impose cloud body limits", () => {
    const source = "文".repeat(1_100_000);
    const markdown = editorStateToMarkdown(state(paragraph(text(source))));
    expect(textOf(markdown)).toEqual([{ text: source, marks: [] }]);
  });
});
