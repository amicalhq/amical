// The prompts of a meeting summary that this device writes.

export interface SummaryPrompt {
  system: string;
  user: string;
}

/** The language value of a summary in the main language of the meeting. */
export const AUTO_LANGUAGE = "auto";

const TITLE_PREFIX = "TITLE:";

const SPEAKERS =
  'In the transcript, "You" is the user and "Others" are the other people in the meeting. Lines with no speaker can be of any person.';

function languageRule(language: string): string {
  if (language === AUTO_LANGUAGE) {
    return "Write the title, the headings and the summary in the language that most of the transcript is in.";
  }
  const name = new Intl.DisplayNames(["en"], { type: "language" }).of(language);
  return `Write the title, the headings and the summary in ${name ?? language} (${language}).`;
}

function summaryRules(source: string, language: string): string {
  return [
    `You write the summary of a meeting from ${source} and from the notes that the user typed in the meeting.`,
    "",
    "Rules:",
    `- The first line is "${TITLE_PREFIX} " and a title of 3 to 6 words for the meeting. Then an empty line, then the summary.`,
    "- Start the summary with one or two sentences that say what the meeting was about and what came out of it.",
    '- Then one section per topic of the meeting: a "## " heading that names the topic, and short bullet points.',
    "- Then a section with the decisions, and a section with the next steps. Start each next step with who does it: You, Others, or a name only if the name was spoken. Leave out a section that would be empty.",
    "- Use only what the transcript and the notes say. Do not add names, numbers, dates or tasks that are not there.",
    "- Format: Markdown with headings, paragraphs, bullet lists and bold text only. No tables and no code blocks.",
    `- ${SPEAKERS}`,
    `- ${languageRule(language)}`,
  ].join("\n");
}

const tagged = (tag: string, text: string) => `<${tag}>\n${text}\n</${tag}>`;

const notesBlock = (notes: string) => (notes ? [tagged("notes", notes)] : []);

const partBlocks = (parts: string[]) =>
  parts.map((part, index) => tagged(`part_${index + 1}`, part));

/** The summary from the whole transcript, in one call. */
export function singlePrompt(input: {
  transcript: string;
  notes: string;
  language: string;
}): SummaryPrompt {
  return {
    system: summaryRules("its transcript", input.language),
    user: [
      ...notesBlock(input.notes),
      tagged("transcript", input.transcript),
    ].join("\n\n"),
  };
}

/** The notes of one part of a long transcript. */
export function partPrompt(transcript: string): SummaryPrompt {
  return {
    system: [
      "You get one part of the transcript of a meeting. Write notes of this part as short bullet points: the topics, the facts, the decisions and the next steps with who does them.",
      "Keep each name, number and date. Use only what the transcript says. Write in the language of the transcript. Write the bullet points only, with no introduction.",
      SPEAKERS,
    ].join("\n"),
    user: tagged("transcript", transcript),
  };
}

/** Shorter notes from the notes of parts that follow each other. */
export function mergePrompt(parts: string[]): SummaryPrompt {
  return {
    system: [
      "You get notes of parts of one meeting, in the order of the meeting. Write them again as one shorter list of bullet points.",
      "Keep each decision and each next step with who does it, and each name, number and date. Use the language of the notes. Write the bullet points only, with no introduction.",
    ].join("\n"),
    user: partBlocks(parts).join("\n\n"),
  };
}

/** The summary from the notes of the parts of a long transcript. */
export function reducePrompt(input: {
  parts: string[];
  notes: string;
  language: string;
}): SummaryPrompt {
  return {
    system: summaryRules(
      "notes of the parts of its transcript, in the order of the meeting,",
      input.language,
    ),
    user: [...notesBlock(input.notes), ...partBlocks(input.parts)].join("\n\n"),
  };
}

/** A shorter form of long notes that the user typed. */
export function notesDigestPrompt(notes: string): SummaryPrompt {
  return {
    system: [
      "You get notes that a person typed in a meeting. Write them again in a shorter form, as bullet points.",
      "Keep each fact, name, number, date, decision and task. Use the language of the notes. Write the bullet points only, with no introduction.",
    ].join("\n"),
    user: tagged("notes", notes),
  };
}

/** Takes the title line off the text of a summary. */
export function splitTitle(text: string): {
  title: string | null;
  body: string;
} {
  const trimmed = text.trim();
  const [first = "", ...rest] = trimmed.split("\n");
  const match = /^[#*\s]*title\**\s*[:：]\s*(.*)$/i.exec(first);
  if (!match) return { title: null, body: trimmed };
  const title = match[1]!.replace(/^["'“”*\s]+|["'“”*\s]+$/g, "").slice(0, 120);
  return { title: title || null, body: rest.join("\n").trim() };
}
