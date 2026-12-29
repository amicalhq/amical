import { describe, expect, it } from "vite-plus/test";
import {
  ASK_CHAT_FRESH_MS,
  askChatAfterNoteOpen,
  askChatAtStart,
} from "../../src/renderer/main/components/ask/ask-rules";

const NOW = 1_800_000_000_000;
const fresh = { id: "fresh", lastQuestionAtMs: NOW - ASK_CHAT_FRESH_MS + 1 };
const old = { id: "old", lastQuestionAtMs: NOW - ASK_CHAT_FRESH_MS };

describe("the current chat", () => {
  it("starts with the newest chat only while it is fresh", () => {
    expect(askChatAtStart(fresh, NOW)).toBe("fresh");
    expect(askChatAtStart(old, NOW)).toBeNull();
    expect(askChatAtStart(undefined, NOW)).toBeNull();
  });

  it("becomes a new chat when a different note opens after 2 hours", () => {
    expect(askChatAfterNoteOpen(old, "a", "b", NOW)).toBeNull();
    expect(askChatAfterNoteOpen(old, null, "b", NOW)).toBeNull();
  });

  it("stays for the same note, and for a fresh chat", () => {
    expect(askChatAfterNoteOpen(old, "a", "a", NOW)).toBe("old");
    expect(askChatAfterNoteOpen(fresh, "a", "b", NOW)).toBe("fresh");
  });
});
