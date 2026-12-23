import type { GenerationErrorCode } from "../../db/note-generations";
import type {
  NoteGenerationPartial,
  NoteGenerationPartialRange,
} from "../../db/schema";
import type { LanguageModelClient } from "./language-model-client";
import {
  mergePrompt,
  notesDigestPrompt,
  partPrompt,
  reducePrompt,
  singlePrompt,
  splitTitle,
  type SummaryPrompt,
} from "./summary-prompt";

/**
 * The input limits of one model call, in tokens. notesTokens: how much of
 * the input the notes of the user can take; longer notes get a digest first.
 * "small" leaves room for the output in a context of 8192 tokens.
 */
export const SUMMARY_BUDGETS = {
  small: { inputTokens: 5500, notesTokens: 1500 },
  large: { inputTokens: 12_000, notesTokens: 3000 },
} as const;
/** The output limit of the call that writes the summary. */
const SUMMARY_OUTPUT_TOKENS = 1500;
/** The output limit of a call that writes notes of a part. */
const PART_OUTPUT_TOKENS = 500;
/** What the chat format of a model adds around a prompt. */
const PROMPT_MARGIN_TOKENS = 64;
/** How often notes of parts are made shorter before the run gives up. */
const MAX_REDUCE_LEVELS = 4;
/** A summary is a sync item later; this leaves room under the item limit. */
export const SUMMARY_LIMIT_BYTES = 96 * 1024;
// Plans are made with this estimate, and then checked with the real count.
const PLAN_CHARS_PER_TOKEN = 3;

/** One line of a transcript, with where it is in the store. */
export interface SummaryLine {
  recordingId: string;
  rev: number;
  seq: number;
  /** As the model reads it: "[10:14] You: ...". */
  text: string;
}

export type SummaryUnitKind = "single" | "map" | "reduce" | "notes digest";

export interface SummaryCall {
  kind: SummaryUnitKind;
  modelId: string;
  inputTokens: number | null;
  outputTokens: number | null;
  ms: number;
  stopReason: "stop" | "length";
}

export interface SummarizeInput {
  client: LanguageModelClient;
  /** The transcripts of the note in order. */
  lines: SummaryLine[];
  /** The notes that the user typed, as Markdown. */
  notes: string;
  /** BCP 47, or "auto". */
  language: string;
  /** What an earlier run of the same inputs wrote. */
  partials: NoteGenerationPartial[];
  /** False when the earlier run had another model. */
  sameModel: boolean;
  /** Asked at each unit border; a unit that runs is not stopped. */
  shouldStop: () => boolean;
  signal?: AbortSignal;
  onPartials: (partials: NoteGenerationPartial[]) => void;
  onProgress: (part: number, parts: number) => void;
  onCall: (call: SummaryCall) => void;
}

export type SummarizeResult =
  | { status: "done"; content: string; suggestedTitle: string | null }
  | { status: "stopped" }
  | {
      status: "failed";
      code: Extract<
        GenerationErrorCode,
        "context_overflow" | "model_failed" | "provider_failed"
      >;
    };

const STOPPED = Symbol("stopped");
const OVERFLOW = Symbol("overflow");

type TranscriptRange = Extract<
  NoteGenerationPartialRange,
  { recordingId: string }
>;
const isTranscriptRange = (
  range: NoteGenerationPartialRange,
): range is TranscriptRange => range !== "notes" && "recordingId" in range;

/** Notes of transcript parts in order, each for parts from..to of the plan. */
interface Part {
  from: number;
  to: number;
  text: string;
}

/**
 * Writes the summary of a meeting: in one call when the input fits the
 * model, else notes per part of the transcript (map) and then the summary
 * from these notes (reduce). No prompt above the input limit is sent: a
 * context error stops a local model, and a provider can cut the prompt.
 */
export async function summarize(
  input: SummarizeInput,
): Promise<SummarizeResult> {
  try {
    const text = await new SummaryRun(input).run();
    const { title, body } = splitTitle(text);
    const content = cutAtSectionEnd(body);
    // For example, a model that used all its output to think.
    if (!content.trim()) throw new Error("The model wrote no summary");
    return { status: "done", content, suggestedTitle: title };
  } catch (error) {
    if (error === STOPPED) return { status: "stopped" };
    if (error === OVERFLOW) {
      return { status: "failed", code: "context_overflow" };
    }
    throw error;
  }
}

class SummaryRun {
  private readonly budget: (typeof SUMMARY_BUDGETS)["small" | "large"];
  private partials: NoteGenerationPartial[];
  private done = 0;
  private planned = 0;

  constructor(private readonly input: SummarizeInput) {
    this.budget = SUMMARY_BUDGETS[input.client.context];
    this.partials = [...input.partials];
  }

  async run(): Promise<string> {
    const { lines, language } = this.input;
    const notes = await this.fitNotes();
    const single = singlePrompt({
      transcript: lines.map(({ text }) => text).join("\n"),
      notes,
      language,
    });
    if (await this.fits(single)) {
      this.planned += 1;
      return this.call("single", single, SUMMARY_OUTPUT_TOKENS);
    }
    return this.reduce(await this.mapParts(), notes);
  }

  /** The notes of the user, or their digest when they are long. */
  private async fitNotes(): Promise<string> {
    const { notesTokens, inputTokens } = this.budget;
    const notes = this.input.notes.trim();
    if (!notes || (await this.count(notes)) <= notesTokens) return notes;
    const stored = this.partials.find(({ range }) => range === "notes");
    if (stored && (await this.count(stored.text)) <= notesTokens) {
      return stored.text;
    }
    // A line with no break can be longer than one call takes.
    const sliceChars = inputTokens;
    let units = notes
      .split("\n")
      .flatMap((line) =>
        line.length > sliceChars
          ? (line.match(new RegExp(`.{1,${sliceChars}}`, "gsu")) ?? [])
          : [line],
      );
    for (let level = 0; level < MAX_REDUCE_LEVELS; level++) {
      const groups = await this.pack(units, (group) =>
        notesDigestPrompt(group.join("\n")),
      );
      this.planned += groups.length;
      const digests: string[] = [];
      for (const group of groups) {
        digests.push(
          await this.call(
            "notes digest",
            notesDigestPrompt(group.join("\n")),
            PART_OUTPUT_TOKENS,
          ),
        );
      }
      const digest = digests.join("\n");
      if ((await this.count(digest)) <= notesTokens) {
        this.savePartial({ range: "notes", text: digest });
        return digest;
      }
      if (groups.length === 1) break;
      units = digests;
    }
    throw OVERFLOW;
  }

  /**
   * Notes of each part of the transcript. A part that an earlier run wrote
   * is kept when its lines are still there; the other lines are cut into
   * parts again, for the model of this run.
   */
  private async mapParts(): Promise<Part[]> {
    const { lines } = this.input;
    const indexOf = (range: TranscriptRange, seq: number) =>
      lines.findIndex(
        (line) =>
          line.recordingId === range.recordingId &&
          line.rev === range.rev &&
          line.seq === seq,
      );
    const stored = this.partials.filter(({ range }) =>
      isTranscriptRange(range),
    );
    const kept = stored.flatMap(({ range, text }) => {
      if (!isTranscriptRange(range)) return [];
      const first = indexOf(range, range.fromSeq);
      const last = indexOf(range, range.toSeq);
      return first >= 0 && last >= first ? [{ first, last, text }] : [];
    });
    const covered = new Set(
      kept.flatMap(({ first, last }) =>
        Array.from({ length: last - first + 1 }, (_, index) => first + index),
      ),
    );

    // The lines of one recording that no kept part has, as they follow.
    const runs: { first: number; lines: SummaryLine[] }[] = [];
    lines.forEach((line, index) => {
      if (covered.has(index)) return;
      const run = runs.at(-1);
      const previous = lines[index - 1];
      if (
        run &&
        !covered.has(index - 1) &&
        previous?.recordingId === line.recordingId &&
        previous.rev === line.rev
      ) {
        run.lines.push(line);
      } else {
        runs.push({ first: index, lines: [line] });
      }
    });
    const todo: { first: number; lines: SummaryLine[] }[] = [];
    for (const run of runs) {
      let first = run.first;
      for (const chunk of await this.pack(run.lines, toPartPrompt)) {
        todo.push({ first, lines: chunk });
        first += chunk.length;
      }
    }

    // Notes of notes are for one cut of the transcript and for one model.
    const sameParts =
      this.input.sameModel &&
      todo.length === 0 &&
      kept.length === stored.length;
    this.partials = this.partials.filter(
      ({ range }) => range === "notes" || isTranscriptRange(range) || sameParts,
    );
    this.planned += todo.length + 1;

    const written = [...kept];
    for (const { first, lines: chunk } of todo) {
      const text = await this.call(
        "map",
        toPartPrompt(chunk),
        PART_OUTPUT_TOKENS,
      );
      const { recordingId, rev, seq: fromSeq } = chunk[0]!;
      const toSeq = chunk.at(-1)!.seq;
      this.savePartial({
        range: { recordingId, rev, fromSeq, toSeq },
        text,
      });
      written.push({ first, last: first + chunk.length - 1, text });
    }
    return written
      .sort((a, b) => a.first - b.first)
      .map(({ text }, index) => ({ from: index, to: index, text }));
  }

  /** The summary from the notes of the parts; first shorter notes, if needed. */
  private async reduce(parts: Part[], notes: string): Promise<string> {
    const { language } = this.input;
    for (let level = 0; ; level++) {
      const final = reducePrompt({
        parts: parts.map(({ text }) => text),
        notes,
        language,
      });
      if (await this.fits(final)) {
        return this.call("reduce", final, SUMMARY_OUTPUT_TOKENS);
      }
      const groups = await this.pack(parts, toMergePrompt);
      // No two parts fit one call: the notes cannot get shorter.
      if (
        level === MAX_REDUCE_LEVELS ||
        groups.every(({ length }) => length === 1)
      ) {
        throw OVERFLOW;
      }
      // Each group with the shorter notes that an earlier run wrote for it.
      const merged = groups.map((group) => {
        const from = group[0]!.from;
        const to = group.at(-1)!.to;
        const stored = this.partials.find(
          ({ range }) =>
            range !== "notes" &&
            "reduceOf" in range &&
            range.reduceOf[0] === from &&
            range.reduceOf[1] === to,
        );
        return { from, to, group, text: stored?.text };
      });
      this.planned += merged.filter(
        ({ group, text }) => group.length > 1 && text === undefined,
      ).length;
      const next: Part[] = [];
      for (const { from, to, group, text } of merged) {
        if (group.length === 1) {
          next.push(group[0]!);
        } else if (text !== undefined) {
          next.push({ from, to, text });
        } else {
          const written = await this.call(
            "reduce",
            toMergePrompt(group),
            PART_OUTPUT_TOKENS,
          );
          this.savePartial({ range: { reduceOf: [from, to] }, text: written });
          next.push({ from, to, text: written });
        }
      }
      parts = next;
    }
  }

  /**
   * Groups of units that follow each other, each small enough for one call.
   * A unit that is too long alone cannot be sent: the run fails.
   */
  private async pack<T extends string | { text: string }>(
    units: T[],
    promptOf: (group: T[]) => SummaryPrompt,
  ): Promise<T[][]> {
    const empty = promptOf([]);
    const roomChars =
      this.budget.inputTokens * PLAN_CHARS_PER_TOKEN -
      empty.system.length -
      empty.user.length;
    const planned: T[][] = [];
    let chars = 0;
    for (const unit of units) {
      const length = (typeof unit === "string" ? unit : unit.text).length + 1;
      const group = planned.at(-1);
      if (group && chars + length <= roomChars) {
        group.push(unit);
        chars += length;
      } else {
        planned.push([unit]);
        chars = length;
      }
    }
    // The estimate is too low for some languages: halve until the count fits.
    const groups: T[][] = [];
    const check = async (group: T[]): Promise<void> => {
      if (await this.fits(promptOf(group))) {
        groups.push(group);
        return;
      }
      if (group.length === 1) throw OVERFLOW;
      const half = Math.ceil(group.length / 2);
      await check(group.slice(0, half));
      await check(group.slice(half));
    };
    for (const group of planned) await check(group);
    return groups;
  }

  /** One unit of work. The prompt is counted first, and never sent if long. */
  private async call(
    kind: SummaryUnitKind,
    prompt: SummaryPrompt,
    maxOutputTokens: number,
  ): Promise<string> {
    const { client, shouldStop, signal, onProgress, onCall } = this.input;
    if (shouldStop()) throw STOPPED;
    if (!(await this.fits(prompt))) throw OVERFLOW;
    onProgress(this.done + 1, Math.max(this.planned, this.done + 1));
    const startedAt = Date.now();
    const result = await client.generate({
      ...prompt,
      maxOutputTokens,
      signal,
    });
    // The result of a unit that ends after a stop is dropped.
    if (shouldStop()) throw STOPPED;
    this.done += 1;
    onCall({
      kind,
      modelId: client.modelId,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      ms: Date.now() - startedAt,
      stopReason: result.stopReason,
    });
    return result.text.trim();
  }

  private savePartial(partial: NoteGenerationPartial): void {
    this.partials = [
      ...this.partials.filter(
        ({ range }) => !(range === "notes" && partial.range === "notes"),
      ),
      partial,
    ];
    this.input.onPartials(this.partials);
  }

  private count(text: string): Promise<number> {
    return this.input.client.countTokens(text);
  }

  private async fits({ system, user }: SummaryPrompt): Promise<boolean> {
    const tokens = await this.count(`${system}\n${user}`);
    return tokens + PROMPT_MARGIN_TOKENS <= this.budget.inputTokens;
  }
}

const toPartPrompt = (lines: SummaryLine[]) =>
  partPrompt(lines.map(({ text }) => text).join("\n"));
const toMergePrompt = (parts: Part[]) =>
  mergePrompt(parts.map(({ text }) => text));

/** A text above the limit ends at the last section that fits whole. */
export function cutAtSectionEnd(
  content: string,
  limitBytes = SUMMARY_LIMIT_BYTES,
): string {
  const bytes = Buffer.from(content, "utf8");
  if (bytes.byteLength <= limitBytes) return content;
  const head = new TextDecoder("utf-8")
    .decode(bytes.subarray(0, limitBytes))
    // A character that the cut went through.
    .replace(/�+$/, "");
  const section = head.lastIndexOf("\n#");
  const paragraph = head.lastIndexOf("\n\n");
  const end = section > 0 ? section : paragraph > 0 ? paragraph : head.length;
  return head.slice(0, end).trimEnd();
}
