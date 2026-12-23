import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkStringify from "remark-stringify";
import remarkGfm from "remark-gfm";
import { isSafeNoteUrl } from "@amical/note-doc";
import type {
  Nodes,
  Root,
  PhrasingContent,
  BlockContent,
  ListItem,
} from "mdast";

// Converts the editor format of old app versions (Lexical) to Markdown, for
// legacy.ts, and finds the first line of a note. The editor of today uses
// @amical/note-doc.
const markdown = unified()
  .use(remarkParse)
  .use(remarkGfm, { singleTilde: false })
  .use(remarkStringify, {
    bullet: "-",
    emphasis: "*",
    strong: "*",
    fences: true,
    listItemIndent: "one",
    handlers: {
      text(node, parent, state, info) {
        const output = state.safe(node.value, info);
        // GFM deletion delimiters cannot touch whitespace. Strong/emphasis are
        // handled by the serializer, but its delete handler needs this escape.
        return parent?.type === "delete"
          ? output.replace(/^[ \t]+|[ \t]+$/g, (spaces) =>
              [...spaces].map((char) => `&#${char.charCodeAt(0)};`).join(""),
            )
          : output;
      },
    },
  });

export interface EditorNode {
  type: string;
  version: number;
  children?: EditorNode[];
  text?: string;
  /** The styles of a text, one bit for each. */
  format?: number;
  tag?: string;
  listType?: string;
  start?: number;
  checked?: boolean;
  language?: string;
  url?: string;
  title?: string | null;
  isUnlinked?: boolean;
}
export interface NoteEditorState {
  root: EditorNode & { children: EditorNode[] };
}

function unsupported(reason: string): never {
  throw new Error(`Unsupported note formatting: ${reason}`);
}
function children(node: EditorNode): EditorNode[] {
  if (!Array.isArray(node.children)) throw new Error("Malformed note children");
  return node.children;
}
function check(node: EditorNode) {
  if (!node || typeof node !== "object" || typeof node.type !== "string")
    throw new Error("Malformed note node");
  if (node.version !== undefined && node.version !== 1)
    unsupported("node version");
}
function inline(nodes: EditorNode[]): PhrasingContent[] {
  const merged: EditorNode[] = [];
  for (const node of nodes) {
    check(node);
    const previous = merged.at(-1);
    if (
      node.type === "text" &&
      previous?.type === "text" &&
      (node.format ?? 0) === (previous.format ?? 0) &&
      typeof node.text === "string" &&
      typeof previous.text === "string"
    ) {
      previous.text += node.text;
    } else merged.push({ ...node });
  }
  return merged.flatMap((node): PhrasingContent[] => {
    if (node.type === "linebreak") return [{ type: "break" }];
    if (node.type === "autolink" && node.isUnlinked)
      return inline(children(node));
    if (node.type === "link" || node.type === "autolink") {
      if (typeof node.url !== "string" || !isSafeNoteUrl(node.url))
        unsupported("link scheme");
      return [
        {
          type: "link",
          url: node.url,
          title: node.title ?? null,
          children: inline(children(node)) as Exclude<
            PhrasingContent,
            { type: "link" }
          >[],
        },
      ];
    }
    if (node.type !== "text" && node.type !== "tab") unsupported(node.type);
    if (typeof node.text !== "string") throw new Error("Malformed note text");
    const format = node.format ?? 0;
    if (format & 16) {
      if (/[\r\n]/.test(node.text)) unsupported("multiline inline code");
    }
    let result: PhrasingContent =
      format & 16
        ? { type: "inlineCode", value: node.text }
        : { type: "text", value: node.text };
    if (format & 2) result = { type: "emphasis", children: [result] };
    if (format & 1) result = { type: "strong", children: [result] };
    if (format & 4) result = { type: "delete", children: [result] };
    return node.text ? [result] : [];
  });
}
function codeText(node: EditorNode): string {
  return children(node)
    .map((child) => {
      if (child.type === "linebreak") return "\n";
      if (
        !["text", "code-highlight", "tab"].includes(child.type) ||
        typeof child.text !== "string"
      )
        unsupported("code child");
      return child.text;
    })
    .join("");
}
const inlineTypes = new Set(["text", "tab", "linebreak", "link", "autolink"]);
function blocks(nodes: EditorNode[]): BlockContent[] {
  return nodes.map((node): BlockContent => {
    check(node);
    switch (node.type) {
      case "paragraph":
        return { type: "paragraph", children: inline(children(node)) };
      case "heading": {
        if (!/^h[1-6]$/.test(node.tag ?? "")) unsupported("heading level");
        return {
          type: "heading",
          depth: Number(node.tag!.slice(1)) as 1 | 2 | 3 | 4 | 5 | 6,
          children: inline(children(node)),
        };
      }
      case "quote":
        return {
          type: "blockquote",
          children: children(node).every((child) => inlineTypes.has(child.type))
            ? [{ type: "paragraph", children: inline(children(node)) }]
            : blocks(children(node)),
        };
      case "horizontalrule":
        return { type: "thematicBreak" };
      case "code":
        return {
          type: "code",
          lang: node.language || null,
          value: codeText(node),
        };
      case "list": {
        if (!["number", "bullet", "check"].includes(node.listType ?? ""))
          unsupported("list type");
        const items: ListItem[] = [];
        for (const item of children(node)) {
          check(item);
          if (item.type !== "listitem") unsupported("list child");
          const contents = children(item);
          // Lexical represents nested lists using a sibling wrapper list item.
          if (
            contents.length === 1 &&
            contents[0].type === "list" &&
            items.length
          ) {
            items[items.length - 1].children.push(...blocks(contents));
            continue;
          }
          const itemBlocks: BlockContent[] = [];
          let pending: EditorNode[] = [];
          const flush = () => {
            if (pending.length) {
              itemBlocks.push({ type: "paragraph", children: inline(pending) });
              pending = [];
            }
          };
          for (const child of contents) {
            if (inlineTypes.has(child.type)) pending.push(child);
            else {
              flush();
              itemBlocks.push(...blocks([child]));
            }
          }
          flush();
          items.push({
            type: "listItem",
            spread:
              itemBlocks.filter((block) => block.type === "paragraph").length >
              1,
            checked: node.listType === "check" ? (item.checked ?? false) : null,
            children: itemBlocks,
          });
        }
        return {
          type: "list",
          ordered: node.listType === "number",
          start: node.listType === "number" ? (node.start ?? 1) : null,
          spread: false,
          children: items,
        };
      }
      default:
        return unsupported(node.type);
    }
  });
}

export function editorStateToMarkdown(value: unknown): string {
  if (!value || typeof value !== "object" || !("root" in value))
    throw new Error("Malformed note document");
  const root = (value as NoteEditorState).root;
  check(root);
  if (root.type !== "root") throw new Error("Malformed note root");
  const tree: Root = { type: "root", children: blocks(children(root)) };
  if (
    tree.children.every(
      (node) => node.type === "paragraph" && node.children.length === 0,
    )
  )
    return "";
  const result = markdown.stringify(tree);
  // Refuse to mark a conversion successful if Markdown cannot carry its
  // structure or text. The caller retains the complete original for recovery.
  if (
    JSON.stringify(semanticTree(tree)) !==
    JSON.stringify(semanticTree(markdown.parse(result)))
  ) {
    unsupported("content cannot round-trip through the Markdown profile");
  }
  return result;
}

function semanticTree(value: unknown): unknown {
  const node = value as {
    type: string;
    children?: unknown[];
    value?: string;
    depth?: number;
    url?: string;
    title?: string;
    ordered?: boolean;
    start?: number;
    checked?: boolean;
    lang?: string;
  };
  const result: Record<string, unknown> = { type: node.type };
  for (const key of [
    "value",
    "depth",
    "url",
    "title",
    "ordered",
    "start",
    "checked",
    "lang",
  ] as const) {
    if (node[key] != null) result[key] = node[key];
  }
  if (node.children && (node.type === "paragraph" || node.type === "heading")) {
    result.children = readInline(node.children as PhrasingContent[]);
  } else if (node.children) {
    result.children = node.children.map(semanticTree).filter((child) => {
      const block = child as { type: string; children?: unknown[] };
      return block.type !== "paragraph" || block.children?.length;
    });
  }
  return result;
}

/** What a line of text is, so that two Markdown trees can be compared. */
type InlineNode =
  | { type: "text"; text: string; format: number }
  | { type: "linebreak" }
  | { type: "link"; url: string; title: string | null; children: InlineNode[] };

function textLines(value: string, format: number): InlineNode[] {
  return value
    .split("\n")
    .flatMap((text, index): InlineNode[] => [
      ...(index ? [{ type: "linebreak" as const }] : []),
      ...(text ? [{ type: "text" as const, text, format }] : []),
    ]);
}
function readInline(nodes: PhrasingContent[], format = 0): InlineNode[] {
  const result = nodes.flatMap((node): InlineNode[] => {
    switch (node.type) {
      case "text":
      case "html":
        return textLines(node.value, format);
      case "inlineCode":
        return [{ type: "text", text: node.value, format: format | 16 }];
      case "break":
        return [{ type: "linebreak" }];
      case "strong":
        return readInline(node.children, format | 1);
      case "emphasis":
        return readInline(node.children, format | 2);
      case "delete":
        return readInline(node.children, format | 4);
      case "link":
        return isSafeNoteUrl(node.url)
          ? [
              {
                type: "link",
                url: node.url,
                title: node.title ?? null,
                children: readInline(node.children, format),
              },
            ]
          : readInline(node.children, format);
      default:
        return unsupported(`Markdown ${node.type}`);
    }
  });
  // Adjacent text with the same format is one text.
  return result.reduce<InlineNode[]>((merged, node) => {
    const prev = merged.at(-1);
    if (
      prev?.type === "text" &&
      node.type === "text" &&
      prev.format === node.format
    )
      prev.text += node.text;
    else merged.push(node);
    return merged;
  }, []);
}

const containerTypes = new Set(["root", "blockquote", "list", "listItem"]);
function plainText(node: Nodes): string {
  if (node.type === "break") return "\n";
  if ("value" in node) return node.value;
  if (!("children" in node)) return "";
  return node.children
    .map(plainText)
    .join(containerTypes.has(node.type) ? "\n" : "");
}

/** The first line that has text, without its formatting. */
export function firstLineOfText(value: string): string {
  const firstLine = (part: string) =>
    plainText(markdown.parse(part)).trim().split("\n", 1)[0].trimEnd();
  // Only the start, and its first block before the rest, so that a list or a
  // search of many long notes stays fast.
  const start = value.slice(0, 1000);
  return firstLine(start.split("\n\n", 1)[0]) || firstLine(start);
}

/** True if there is no text, for example only spaces or an empty list. */
export function isBlankMarkdown(value: string): boolean {
  return !plainText(markdown.parse(value)).trim();
}
