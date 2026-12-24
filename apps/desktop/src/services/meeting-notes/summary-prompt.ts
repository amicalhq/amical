// The prompts of a meeting summary that this device writes.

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

function summaryRules(language: string): string {
  return [
    "You write the summary of a meeting from its transcript and from the notes that the user typed in the meeting.",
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

export function summaryPrompt(input: {
  transcript: string;
  notes: string;
  language: string;
}): { system: string; user: string } {
  const notes = input.notes.trim();
  return {
    system: summaryRules(input.language),
    user: [
      ...(notes ? [tagged("notes", notes)] : []),
      tagged("transcript", input.transcript),
    ].join("\n\n"),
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
