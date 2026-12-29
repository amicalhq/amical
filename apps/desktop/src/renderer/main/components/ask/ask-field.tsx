import {
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type Ref,
  type RefObject,
} from "react";
import { ArrowUp, FileText } from "lucide-react";
import { keepPreviousData } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { api } from "@/trpc/react";

export interface AskNote {
  id: string;
  title: string;
}

/** The content of the field: text, with each tagged note in its place. */
export type AskDraft = (string | AskNote)[];

export interface AskFieldHandle {
  focus: () => void;
  /** Another text in the place of what the user wrote. */
  load: (draft: AskDraft) => void;
}

const MENU_ROWS = 6;
const FILE_ICON =
  // oxlint-disable-next-line shadcn/no-raw-colors -- Attributes of an SVG, not classes.
  '<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="shrink-0 text-muted-foreground"><path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z"/><path d="M14 2v4a2 2 0 0 0 2 2h4"/></svg>';
const REMOVE_ICON =
  // oxlint-disable-next-line shadcn/no-raw-colors -- Attributes of an SVG, not classes.
  '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>';

// The chips are plain DOM nodes: the browser owns the content of the field,
// so that the text, the chips and the cursor stay in one editable line.
function createChip(note: AskNote, removeLabel: string, auto = false) {
  const chip = document.createElement("span");
  chip.className =
    "mr-1.5 inline-flex h-[22px] max-w-full select-none items-center gap-1 whitespace-nowrap rounded-md border bg-muted px-1.5 align-middle text-xs font-medium leading-none";
  chip.contentEditable = "false";
  chip.dataset.noteId = note.id;
  chip.dataset.noteTitle = note.title;
  if (auto) chip.dataset.auto = "true";
  chip.title = note.title;
  chip.innerHTML = FILE_ICON;
  const label = document.createElement("span");
  label.className = "max-w-[24ch] truncate leading-5";
  label.textContent = note.title;
  const remove = document.createElement("button");
  remove.type = "button";
  remove.dataset.removeNote = "true";
  remove.setAttribute("aria-label", removeLabel);
  remove.className =
    "-mr-[3px] grid size-4 shrink-0 place-items-center rounded hover:bg-foreground/15";
  remove.innerHTML = REMOVE_ICON;
  chip.append(label, remove);
  return chip;
}

const isChip = (node: Node | null): node is HTMLElement =>
  node instanceof HTMLElement && !!node.dataset.noteId;

function readDraft(root: HTMLElement): AskDraft {
  const draft: AskDraft = [];
  const addText = (text: string) => {
    const last = draft.length - 1;
    if (typeof draft[last] === "string") draft[last] += text;
    else draft.push(text);
  };
  const read = (node: Node) => {
    if (isChip(node)) {
      if (!node.dataset.auto)
        draft.push({
          id: node.dataset.noteId ?? "",
          title: node.dataset.noteTitle ?? "",
        });
    } else if (node.nodeName === "BR") addText("\n");
    else if (node.nodeType === Node.TEXT_NODE) addText(node.textContent ?? "");
    else node.childNodes.forEach(read);
  };
  read(root);
  return draft;
}

function placeCaretAtEnd(el: HTMLElement) {
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

interface AskFieldProps {
  ref?: Ref<AskFieldHandle>;
  /** In the panel the field has no box of its own. */
  variant: "dock" | "page";
  /** An answer is being written: the button stops it. */
  busy: boolean;
  /** False when no model can answer. */
  canSend: boolean;
  /** The note that goes with the next question by itself. */
  note: AskNote | null;
  /** The open note, also after the user removed its chip. */
  openNoteId: string | null;
  /** Kept by the owner, so that the content lives longer than the field. */
  draftRef: RefObject<AskDraft>;
  /** True when the question went out. On false the content stays. */
  onSend: (text: string, tagged: AskNote[]) => Promise<boolean>;
  onStop: () => void;
  onRemoveNote: () => void;
  onRestoreNote: () => void;
}

export function AskField({
  ref,
  variant,
  busy,
  canSend,
  note,
  openNoteId,
  draftRef,
  onSend,
  onStop,
  onRemoveNote,
  onRestoreNote,
}: AskFieldProps) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLDivElement>(null);
  const filled = useRef(false);
  const [hasText, setHasText] = useState(false);
  // The text after "@" at the end of the field, while the notes menu is open.
  const [query, setQuery] = useState<string | null>(null);
  const [selected, setSelected] = useState(0);
  const untitled = t("settings.notes.untitledTitle");
  const removeLabel = (title: string) =>
    t("settings.ask.field.removeNote", { title });

  const { data: notes = [] } = api.notes.searchNotes.useQuery(
    { query: query ?? "", limit: MENU_ROWS },
    { enabled: query !== null, placeholderData: keepPreviousData },
  );
  // The notes of the text before stay until the next ones come.
  const hits =
    query === null
      ? []
      : notes
          .filter(({ title }) => title.toLowerCase().includes(query))
          .map(({ id, title }) => ({ id, title: title || untitled }));
  const selectedHit = Math.min(selected, hits.length - 1);

  // After each change: keep the owner's copy, and read the state from the DOM.
  const sync = () => {
    const el = inputRef.current;
    if (!el) return;
    const content = readDraft(el);
    const text = content.filter((part) => typeof part === "string").join("");
    // An emptied field keeps a line break, which would move the hint text
    // to a second line.
    if (!text.trim()) el.querySelectorAll("br").forEach((br) => br.remove());
    el.toggleAttribute("data-empty", !text.trim());
    draftRef.current = content;
    setHasText(text.trim() !== "");
    if (note && !el.querySelector("[data-auto]")) onRemoveNote();
    const tail = content.at(-1);
    const mention =
      typeof tail === "string" ? /(?:^|\s)@([^@\s]*)$/.exec(tail) : null;
    setQuery(mention ? mention[1].toLowerCase() : null);
    if (!mention) setSelected(0);
  };

  const fill = (el: HTMLElement, parts: AskDraft) => {
    for (const part of parts)
      el.append(
        typeof part === "string"
          ? part
          : createChip(part, removeLabel(part.title)),
      );
  };

  const noteId = note?.id;
  const noteTitle = note?.title;
  // Only the automatic chip follows the props; the rest is the user's.
  const showNote = useEffectEvent(() => {
    const el = inputRef.current;
    if (!el) return;
    if (!filled.current) {
      filled.current = true;
      fill(el, draftRef.current);
    }
    const chip = el.querySelector<HTMLElement>("[data-auto]");
    if (
      chip?.dataset.noteId !== noteId ||
      chip?.dataset.noteTitle !== noteTitle
    ) {
      chip?.remove();
      if (noteId !== undefined && noteTitle !== undefined) {
        el.prepend(
          createChip(
            { id: noteId, title: noteTitle },
            removeLabel(noteTitle),
            true,
          ),
        );
        // Text after the chip gives the cursor a place.
        if (el.childNodes.length === 1) el.append(" ");
      }
    }
    sync();
  });
  useLayoutEffect(() => showNote(), [noteId, noteTitle]);

  const focus = () => {
    const el = inputRef.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    placeCaretAtEnd(el);
  };
  const load = (parts: AskDraft) => {
    const el = inputRef.current;
    if (!el) return;
    el.replaceChildren(...el.querySelectorAll("[data-auto]"));
    fill(el, parts);
    sync();
  };
  useImperativeHandle(ref, () => ({ focus, load }));

  const tagNote = (tagged: AskNote) => {
    const el = inputRef.current;
    if (!el) return;
    // The text that the user typed after "@" goes away.
    el.normalize();
    const last = el.lastChild;
    if (last?.nodeType === Node.TEXT_NODE)
      last.textContent = (last.textContent ?? "").replace(
        /(^|\s)@\S*\s*$/,
        "$1",
      );
    if (tagged.id === openNoteId) onRestoreNote();
    else if (
      ![...el.querySelectorAll<HTMLElement>("[data-note-id]")].some(
        (chip) => chip.dataset.noteId === tagged.id,
      )
    )
      el.append(createChip(tagged, removeLabel(tagged.title)), " ");
    focus();
    sync();
  };

  const send = async () => {
    const el = inputRef.current;
    if (!el || busy || !canSend) return;
    const content = readDraft(el);
    if (!content.some((part) => typeof part === "string" && part.trim()))
      return;
    // In the question, a tagged note is its title.
    const text = content
      .map((part) => (typeof part === "string" ? part : ` ${part.title} `))
      .join("")
      .replace(/[^\S\n]+/g, " ")
      .trim();
    const tagged = content.filter((part) => typeof part !== "string");
    setQuery(null);
    if (!(await onSend(text, tagged))) return;
    draftRef.current = [];
    // The field can be gone by now: the panel closed, or the page changed.
    const now = inputRef.current;
    if (!now) return;
    for (const node of [...now.childNodes])
      if (!(isChip(node) && node.dataset.auto)) node.remove();
    if (now.firstChild) now.append(" ");
    if (document.activeElement === now) placeCaretAtEnd(now);
    sync();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const el = inputRef.current;
    // Keys that go to the input method, for example Enter to accept a word.
    if (!el || event.target !== el || event.nativeEvent.isComposing) return;
    if (event.key === "Backspace") {
      // A chip cannot be edited: Backspace after it removes all of it.
      const selection = window.getSelection();
      if (selection?.rangeCount && selection.isCollapsed) {
        const range = selection.getRangeAt(0);
        let before: Node | null = null;
        if (range.startContainer === el)
          before = el.childNodes[range.startOffset - 1] ?? null;
        else if (
          range.startContainer.nodeType === Node.TEXT_NODE &&
          range.startOffset === 0
        )
          before = range.startContainer.previousSibling;
        if (isChip(before)) {
          event.preventDefault();
          before.remove();
          sync();
          return;
        }
      }
    }
    if (hits.length > 0) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : -1;
        setSelected((selectedHit + step + hits.length) % hits.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        tagNote(hits[selectedHit]);
        return;
      }
    }
    if (event.key === "Escape" && query !== null) {
      // The menu closes first. The panel stays open.
      event.preventDefault();
      event.stopPropagation();
      setQuery(null);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (event.shiftKey) {
        document.execCommand("insertLineBreak");
        sync();
      } else void send();
    }
  };

  const hint = t("settings.ask.field.placeholder");
  const dock = variant === "dock";

  return (
    <div
      className={cn(
        "relative shrink-0",
        dock ? "border-t p-1.5" : "mx-auto w-full max-w-[768px] px-6 pb-4.5",
      )}
    >
      {hits.length > 0 && (
        <div
          className={cn(
            "absolute bottom-[calc(100%+4px)] z-10 rounded-lg border bg-background p-1 shadow-lg",
            dock ? "inset-x-1.5" : "inset-x-6",
          )}
        >
          {hits.map((hit, index) => (
            <button
              key={hit.id}
              type="button"
              // The field keeps the focus.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => tagNote(hit)}
              className={cn(
                "flex min-h-[34px] w-full items-center gap-2.25 rounded-md px-2 py-1 text-left text-sm font-medium hover:bg-muted",
                index === selectedHit && "bg-muted",
              )}
            >
              <FileText className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="min-w-0 truncate">{hit.title}</span>
            </button>
          ))}
          <div className="mt-1 border-t px-2 pt-1.5 pb-0.75 text-2xs text-muted-foreground">
            {t("settings.ask.field.tagHint")}
          </div>
        </div>
      )}
      <div
        className={cn(
          "grid grid-cols-[minmax(0,1fr)_28px] items-end gap-1.5",
          dock
            ? "pl-1"
            : "rounded-xl border bg-background py-1.75 pr-1.75 pl-2.5 focus-within:border-brand focus-within:ring-3 focus-within:ring-brand/20",
        )}
      >
        <div
          ref={inputRef}
          contentEditable
          suppressContentEditableWarning
          role="textbox"
          aria-multiline="true"
          aria-label={hint}
          data-placeholder={hint}
          onInput={sync}
          onKeyDown={onKeyDown}
          onMouseDown={(event) => {
            if ((event.target as HTMLElement).closest("[data-remove-note]"))
              event.preventDefault();
          }}
          onClick={(event) => {
            const remove = (event.target as HTMLElement).closest(
              "[data-remove-note]",
            );
            if (!remove) return;
            remove.closest("[data-note-id]")?.remove();
            sync();
            inputRef.current?.focus();
          }}
          onPaste={(event) => {
            // Plain text only, with no markup from the clipboard.
            event.preventDefault();
            event.clipboardData
              .getData("text/plain")
              .split(/\r?\n/)
              .forEach((line, index) => {
                if (index > 0) document.execCommand("insertLineBreak");
                if (line) document.execCommand("insertText", false, line);
              });
            sync();
          }}
          // Not over the title of a low panel.
          className="max-h-[min(120px,calc(100cqh-88px))] min-h-7 overflow-y-auto py-0.5 text-sm leading-6 whitespace-pre-wrap outline-none [overflow-wrap:anywhere] after:pointer-events-none after:text-muted-foreground data-[empty]:after:content-[attr(data-placeholder)]"
        />
        {busy ? (
          <button
            type="button"
            onClick={onStop}
            aria-label={t("settings.ask.field.stop")}
            title={t("settings.ask.field.stop")}
            className="grid size-7 place-items-center rounded-lg bg-primary text-primary-foreground hover:opacity-90"
          >
            <span className="size-2.5 rounded-xs bg-current" />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void send()}
            disabled={!hasText || !canSend}
            aria-label={t("settings.ask.field.send")}
            title={t("settings.ask.field.send")}
            className="grid size-7 place-items-center rounded-lg bg-primary text-primary-foreground hover:opacity-90 disabled:opacity-35"
          >
            <ArrowUp className="size-4" />
          </button>
        )}
      </div>
    </div>
  );
}
