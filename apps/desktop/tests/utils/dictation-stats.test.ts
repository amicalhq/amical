import { describe, expect, it } from "vite-plus/test";
import { countWords } from "@utils/dictation-stats";

describe("dictation stats utils", () => {
  it("counts zero words for empty or whitespace-only strings", () => {
    expect(countWords("")).toBe(0);
    expect(countWords("   \n\t  ")).toBe(0);
  });

  it("counts words across repeated whitespace and newlines", () => {
    expect(countWords("hello")).toBe(1);
    expect(countWords("hello   world")).toBe(2);
    expect(countWords("hello\nworld\tagain")).toBe(3);
  });

  it("treats punctuation-adjacent tokens as words", () => {
    expect(countWords("hello, world!")).toBe(2);
  });

  it("counts non-whitespace languages with locale-aware segmentation", () => {
    expect(countWords("今日はいい天気です", "ja")).toBeGreaterThan(1);
    expect(countWords("今天天氣很好", "zh-TW")).toBeGreaterThan(1);
  });

  it("does not crash on invalid or non-standard locale hints", () => {
    expect(countWords("hello world", "english")).toBe(2);
    expect(countWords("hello world", "definitely-not-a-locale")).toBe(2);
  });
});
