/**
 * The tools that the model can call to answer a question about the notes. The client runs them. The
 * descriptions and schemas are prompt input, so the server and the own-key client use the same ones.
 */

export const ASK_SEARCH_NOTES_TOOL = 'search_notes';
export const ASK_GET_NOTE_TOOL = 'get_note';

export const ASK_SEARCH_DEFAULT_RESULTS = 8;
export const ASK_SEARCH_MAX_RESULTS = 20;

/** The input as JSON Schema. Every key is required, for providers with strict tools. */
interface AskToolSpec {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: {
    readonly type: 'object';
    readonly properties: Record<string, object>;
    readonly required: string[];
    readonly additionalProperties: false;
  };
}

export const ASK_TOOLS: readonly AskToolSpec[] = [
  {
    name: ASK_SEARCH_NOTES_TOOL,
    description:
      'Search the notes of the user: titles, typed notes, summaries and meeting transcripts. Returns the best matches with their date and a short passage. The search finds exact words, not meanings, so use a few specific keywords or names, in the language of the notes. An empty query lists the most recent notes. With dates, it looks only at the notes of those days.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Keywords or names. An empty string lists the most recent notes.',
        },
        limit: {
          type: ['integer', 'null'],
          description: `Maximum number of results, from 1 to ${ASK_SEARCH_MAX_RESULTS}. Null = ${ASK_SEARCH_DEFAULT_RESULTS}.`,
        },
        from: {
          type: ['string', 'null'],
          description:
            'Only notes from this day or later, as YYYY-MM-DD in the time zone of the user. Null = no limit.',
        },
        to: {
          type: ['string', 'null'],
          description:
            'Only notes from this day or earlier, as YYYY-MM-DD in the time zone of the user. Null = no limit.',
        },
      },
      required: ['query', 'limit', 'from', 'to'],
      additionalProperties: false,
    },
  },
  {
    name: ASK_GET_NOTE_TOOL,
    description:
      'Read the full text of one note: its summary, what the user typed, and its meeting transcript. Use it when a passage or a cut focus note is not enough to answer.',
    inputSchema: {
      type: 'object',
      properties: {
        noteId: {
          type: 'string',
          description: 'The noteId of a focus note or of a search_notes result.',
        },
      },
      required: ['noteId'],
      additionalProperties: false,
    },
  },
];
