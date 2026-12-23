import {
  Extension,
  PasteRule,
  wrappingInputRule,
  type Extensions,
} from "@tiptap/core";
import CodeBlockLowlight from "@tiptap/extension-code-block-lowlight";
import Collaboration from "@tiptap/extension-collaboration";
import { Placeholder } from "@tiptap/extensions";
import { Plugin } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { isSafeNoteUrl, noteExtensions } from "@amical/note-doc";
import { find } from "linkifyjs";
import { common, createLowlight } from "lowlight";
import type * as Y from "yjs";

/** Web addresses, also without a protocol, and email addresses. */
const findLinks = (text: string) =>
  find(text, { defaultProtocol: "https" }).filter(
    (link) => link.isLink && isSafeNoteUrl(link.href),
  );

/**
 * Makes links of the addresses in the word before the cursor. TipTap's own
 * autolink also changes old text, for example after a click.
 */
function linkTypedWord(view: EditorView, typed: string): boolean {
  const { selection, schema, tr } = view.state;
  const { $from, empty } = selection;
  const { link } = schema.marks;
  if (!empty || !$from.parent.type.allowsMarkType(link)) return false;
  // One character for each position, so that the match has document positions.
  const text = $from.parent.textBetween(0, $from.parentOffset, " ", " ");
  const word = /\S+$/.exec(text);
  if (!word) return false;
  const wordStart = $from.start() + word.index;
  for (const { start, end, href } of findLinks(word[0])) {
    const [from, to] = [wordStart + start, wordStart + end];
    if (!tr.doc.rangeHasMark(from, to, link))
      tr.addMark(from, to, link.create({ href }));
  }
  if (!tr.docChanged) return false;
  view.dispatch(tr.insertText(typed, selection.from));
  return true;
}

/** What must see a typed character before TipTap does. */
const NoteTyping = Extension.create({
  name: "noteTyping",
  priority: 1000,
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          handleTextInput: (view, from, to, text) => {
            if (/^\s$/.test(text)) return linkTypedWord(view, text);
            // Keeps the stars of `3 * 4 * 5`. TipTap would make " 4 " italic.
            const { doc, tr } = view.state;
            const before = doc.textBetween(Math.max(0, from - 1), from);
            if (!/^[*_~`]$/.test(text) || !/\s/.test(before)) return false;
            view.dispatch(tr.insertText(text, from, to));
            return true;
          },
          handleKeyDown: (view, event) => {
            if (event.key === "Enter" && !event.isComposing)
              linkTypedWord(view, "");
            return false;
          },
        },
      }),
    ];
  },
});

/** What the notes editor adds to the blocks of a note. None of it is stored. */
export const NoteEditing = Extension.create({
  name: "noteEditing",
  // After the lists and the code block, which use Tab in their own way.
  priority: 1,

  addKeyboardShortcuts() {
    return {
      Tab: ({ editor }) =>
        editor.isActive("listItem") ||
        editor.isActive("taskItem") ||
        editor.commands.command(({ tr }) => {
          tr.insertText("\t");
          return true;
        }),
      "Shift-Tab": () => true,
    };
  },

  addInputRules() {
    // TipTap knows `[]`, `[ ]` and `[x]`.
    return [
      wrappingInputRule({
        find: /^\s*\[X\]\s$/,
        type: this.editor.schema.nodes.taskItem,
        getAttributes: { checked: true },
      }),
    ];
  },

  addPasteRules() {
    return [
      new PasteRule({
        find: (text) =>
          findLinks(text).map(({ start, value, href }) => ({
            index: start,
            text: value,
            data: { href },
          })),
        handler: ({ state, range: { from, to }, match }) => {
          const { link } = state.schema.marks;
          // A pasted link can show an address and go to another one.
          if (!state.doc.rangeHasMark(from, to, link))
            state.tr.addMark(from, to, link.create(match.data));
        },
      }),
    ];
  },
});

const lowlight = createLowlight(common);
const highlighter = {
  ...lowlight,
  // To guess the language of a long block is too slow for each key press.
  highlightAuto: (text: string) => lowlight.highlight("javascript", text),
};

export function noteEditorExtensions(
  doc: Y.Doc,
  placeholder: string,
): Extensions {
  return [
    ...noteExtensions.map((extension) =>
      extension.name === "starterKit"
        ? extension.configure({
            codeBlock: false,
            link: {
              isAllowedUri: isSafeNoteUrl,
              markdownLinks: true,
              // A pasted address replaces the selected text.
              linkOnPaste: false,
            },
          })
        : extension,
    ),
    CodeBlockLowlight.configure({
      lowlight: highlighter,
      enableTabIndentation: true,
    }),
    Collaboration.configure({ document: doc }),
    Placeholder.configure({ placeholder }),
    NoteTyping,
    NoteEditing,
  ];
}
