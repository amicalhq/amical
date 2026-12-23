import { getSchema, type Extensions } from '@tiptap/core';
import Code from '@tiptap/extension-code';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import StarterKit from '@tiptap/starter-kit';

/** The blocks and marks of NOTE_DOC_FORMAT. The editors use this list too. */
export const noteExtensions: Extensions = [
  StarterKit.configure({
    code: false,
    // Markdown has no underline.
    underline: false,
    // Yjs has its own undo.
    undoRedo: false,
    // It writes into the document without an edit.
    trailingNode: false,
    link: {
      // It writes links into an old text without an edit.
      autolink: false,
      // Documents keep only the address and the title of a link.
      HTMLAttributes: { target: null, rel: null, class: null },
    },
  }),
  // Bold, italic and strikethrough can be together with inline code, as in Markdown.
  Code.extend({ excludes: 'code' }),
  TaskList,
  TaskItem.configure({ nested: true }),
];

export const noteSchema = getSchema(noteExtensions);
