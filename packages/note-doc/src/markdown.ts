import type {
  BlockContent,
  Link,
  List,
  ListItem,
  Nodes,
  PhrasingContent,
  Root,
  RootContent,
} from 'mdast';
import remarkGfm from 'remark-gfm';
import remarkParse from 'remark-parse';
import remarkStringify from 'remark-stringify';
import { unified } from 'unified';

/**
 * Markdown to the JSON of a note document, and back. Both directions keep every character of the
 * text. A part of the Markdown that has no block here (a table, an image, HTML) becomes plain text.
 */

interface NoteMark {
  type: string;
  attrs?: Record<string, unknown>;
}
export interface NoteNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: NoteNode[];
  marks?: NoteMark[];
  text?: string;
}

const markdown = unified()
  .use(remarkParse)
  .use(remarkGfm, { singleTilde: false })
  .use(remarkStringify, {
    bullet: '-',
    emphasis: '*',
    strong: '*',
    fences: true,
    listItemIndent: 'one',
    handlers: {
      // `~~` next to a space is no strikethrough. The serializer handles this only for `*`.
      text(node, parent, state, info) {
        const output = state.safe(node.value, info);
        return parent?.type === 'delete'
          ? output.replace(/^[ \t]+|[ \t]+$/g, spaces =>
              [...spaces].map(char => `&#${char.charCodeAt(0)};`).join('')
            )
          : output;
      },
    },
  });

/** The links that a note can have. Others stay plain text. */
export function isSafeNoteUrl(url: string): boolean {
  return (
    /^(https?:\/\/|mailto:)/i.test(url) &&
    // eslint-disable-next-line no-control-regex -- A link must not contain control characters.
    !/[\u0000-\u0020\u007f]/.test(url)
  );
}

// ---------------------------------------------------------------------------
// Markdown to document
// ---------------------------------------------------------------------------

/** The characters of a node as they are in the Markdown. */
function sourceOf(node: Nodes, source: string): string {
  return source.slice(node.position?.start.offset, node.position?.end.offset);
}

function textLines(value: string, marks: NoteMark[] = []): NoteNode[] {
  return value
    .split('\n')
    .flatMap((text, index) => [
      ...(index ? [{ type: 'hardBreak' }] : []),
      ...(text ? [{ type: 'text', text, marks }] : []),
    ]);
}

function readInline(nodes: PhrasingContent[], source: string, marks: NoteMark[] = []): NoteNode[] {
  return nodes.flatMap((node): NoteNode[] => {
    const inside = (children: PhrasingContent[], mark: NoteMark) =>
      readInline(children, source, [...marks, mark]);
    switch (node.type) {
      case 'text':
      case 'html':
        return textLines(node.value, marks);
      case 'inlineCode':
        return textLines(node.value, [...marks, { type: 'code' }]);
      case 'break':
        return [{ type: 'hardBreak' }];
      case 'strong':
        return inside(node.children, { type: 'bold' });
      case 'emphasis':
        return inside(node.children, { type: 'italic' });
      case 'delete':
        return inside(node.children, { type: 'strike' });
      case 'link':
        // A link with no text has no characters that can have the mark.
        if (isSafeNoteUrl(node.url) && node.children.length) {
          const attrs = { href: node.url, title: node.title ?? null };
          return inside(node.children, { type: 'link', attrs });
        }
        return textLines(sourceOf(node, source), marks);
      default:
        return textLines(sourceOf(node, source), marks);
    }
  });
}

function readList(node: List, source: string): NoteNode {
  const isTaskList = !node.ordered && node.children.some(item => item.checked != null);
  const content = node.children.map((item): NoteNode => {
    const blocks = readBlocks(item.children, source);
    // TipTap needs a paragraph at the start of an item.
    if (blocks[0]?.type !== 'paragraph') blocks.unshift({ type: 'paragraph' });
    if (isTaskList) {
      return { type: 'taskItem', attrs: { checked: item.checked ?? false }, content: blocks };
    }
    if (item.checked != null) {
      const box = { type: 'text', text: item.checked ? '[x] ' : '[ ] ' };
      blocks[0]!.content = [box, ...(blocks[0]!.content ?? [])];
    }
    return { type: 'listItem', content: blocks };
  });
  if (isTaskList) return { type: 'taskList', content };
  return node.ordered
    ? { type: 'orderedList', attrs: { start: node.start ?? 1 }, content }
    : { type: 'bulletList', content };
}

function readBlocks(nodes: RootContent[], source: string): NoteNode[] {
  return nodes.map((node): NoteNode => {
    switch (node.type) {
      case 'paragraph':
        return { type: 'paragraph', content: readInline(node.children, source) };
      case 'heading': {
        const content = readInline(node.children, source);
        return { type: 'heading', attrs: { level: node.depth }, content };
      }
      case 'blockquote': {
        const content = readBlocks(node.children, source);
        return { type: 'blockquote', content: content.length ? content : [{ type: 'paragraph' }] };
      }
      case 'thematicBreak':
        return { type: 'horizontalRule' };
      case 'code': {
        const content = node.value ? [{ type: 'text', text: node.value }] : [];
        return { type: 'codeBlock', attrs: { language: node.lang ?? null }, content };
      }
      case 'list':
        return readList(node, source);
      case 'html':
        return { type: 'paragraph', content: textLines(node.value) };
      default:
        return { type: 'paragraph', content: textLines(sourceOf(node, source)) };
    }
  });
}

export function markdownToNote(value: string): NoteNode {
  return { type: 'doc', content: readBlocks((markdown.parse(value) as Root).children, value) };
}

// ---------------------------------------------------------------------------
// Document to Markdown
// ---------------------------------------------------------------------------

// The note payload refuses null characters and half surrogate pairs.
const storable = (text: string) => text.replaceAll('\0', '').replace(/[\uD800-\uDFFF]/gu, '\uFFFD');

const sameMark = (a: NoteMark, b: NoteMark) =>
  a.type === b.type && JSON.stringify(a.attrs) === JSON.stringify(b.attrs);

/** The Markdown node around `children` for a mark, or the children for a mark with no form. */
function wrap({ type, attrs }: NoteMark, children: PhrasingContent[]): PhrasingContent[] {
  switch (type) {
    case 'bold':
      return [{ type: 'strong', children }];
    case 'italic':
      return [{ type: 'emphasis', children }];
    case 'strike':
      return [{ type: 'delete', children }];
    case 'link': {
      const url = String(attrs?.href ?? '');
      const title = attrs?.title ? String(attrs.title) : null;
      return isSafeNoteUrl(url)
        ? [{ type: 'link', url, title, children: children as Link['children'] }]
        : children;
    }
    default:
      return children;
  }
}

/** Nests the marks: each mark goes around the longest run of nodes that have it. */
function writeInline(nodes: NoteNode[], done: NoteMark[] = []): PhrasingContent[] {
  const result: PhrasingContent[] = [];
  // The serializer writes each text alone, so two texts next to each other must be one text.
  const add = (node: PhrasingContent) => {
    const last = result.at(-1);
    const isText = node.type === 'text' || node.type === 'inlineCode';
    if (isText && last?.type === node.type) (last as typeof node).value += node.value;
    else result.push(node);
  };
  for (let index = 0; index < nodes.length; ) {
    const node = nodes[index]!;
    const open = (node.marks ?? []).filter(
      mark => mark.type !== 'code' && !done.some(other => sameMark(mark, other))
    );
    const runs = open.map(mark => {
      let end = index + 1;
      while (nodes[end]?.marks?.some(other => sameMark(mark, other))) end++;
      return { mark, end };
    });
    const longest = runs.reduce<(typeof runs)[number] | null>(
      (best, run) => (best && best.end >= run.end ? best : run),
      null
    );
    if (longest) {
      const inside = writeInline(nodes.slice(index, longest.end), [...done, longest.mark]);
      wrap(longest.mark, inside).forEach(add);
      index = longest.end;
      continue;
    }
    if (node.type === 'hardBreak') add({ type: 'break' });
    else if (node.text) {
      const value = storable(node.text);
      const isCode = node.marks?.some(mark => mark.type === 'code');
      add(isCode ? { type: 'inlineCode', value } : { type: 'text', value });
    }
    index++;
  }
  return result;
}

/** The inline content of a block. A line break at the end has no form in Markdown. */
function writeText(node: NoteNode): PhrasingContent[] {
  const content = node.content ?? [];
  let end = content.length;
  while (content[end - 1]?.type === 'hardBreak') end--;
  return writeInline(content.slice(0, end));
}

function writeList(node: NoteNode): List {
  const ordered = node.type === 'orderedList';
  const children = (node.content ?? []).map((item): ListItem => {
    const blocks = writeBlocks(item.content ?? []);
    return {
      type: 'listItem',
      spread: blocks.filter(block => block.type === 'paragraph').length > 1,
      checked: node.type === 'taskList' ? item.attrs?.checked === true : null,
      children: blocks,
    };
  });
  const start = ordered ? Number(node.attrs?.start ?? 1) : null;
  return { type: 'list', ordered, start, spread: false, children };
}

/** Markdown has no empty paragraphs, so they are left out. */
function writeBlocks(nodes: NoteNode[]): BlockContent[] {
  return nodes.flatMap((node): BlockContent[] => {
    const content = node.content ?? [];
    switch (node.type) {
      case 'paragraph': {
        const children = writeText(node);
        return children.length ? [{ type: 'paragraph', children }] : [];
      }
      case 'heading':
        return [{ type: 'heading', depth: node.attrs?.level as 1, children: writeText(node) }];
      case 'blockquote':
        return [{ type: 'blockquote', children: writeBlocks(content) }];
      case 'horizontalRule':
        return [{ type: 'thematicBreak' }];
      case 'codeBlock': {
        const lang = node.attrs?.language ? String(node.attrs.language) : null;
        const value = storable(content.map(child => child.text).join(''));
        return [{ type: 'code', lang, value }];
      }
      case 'bulletList':
      case 'orderedList':
      case 'taskList':
        return [writeList(node)];
      default:
        throw new Error(`No Markdown for note block ${node.type}`);
    }
  });
}

export function noteToMarkdown(note: NoteNode): string {
  const children = writeBlocks(note.content ?? []);
  return children.length ? markdown.stringify({ type: 'root', children }) : '';
}
