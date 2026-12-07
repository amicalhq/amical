import { describe, expect, it } from 'vitest';
import { extractFormattedText, hasTextToFormat } from '../formatted-text.js';

describe('extractFormattedText', () => {
  it.each([
    ['<output>', '<output>Hi there.</output>', 'Hi there.'],
    ['<output> after a preamble', 'Sure: <output> Hi there.</output>', ' Hi there.'],
  ])('returns the text: %s', (_, response, text) => {
    expect(extractFormattedText(response, 'hi there')).toEqual({ text, usedFallback: false });
  });

  it('uses the last block when the model answered, reasoned and answered again', () => {
    const response =
      '<output>Open it, [mistaken_text: click] -> [cue: double click] -> double click.</output>\n\n' +
      'Wait, I need to follow the rules.\nResult:\n<output>Open it with a double click.</output>';
    expect(extractFormattedText(response, 'hi there')).toEqual({
      text: 'Open it with a double click.',
      usedFallback: false,
      tagIssue: 'multiple_blocks',
    });
  });

  it('keeps the complete block and reports a later <output> that never closes', () => {
    expect(extractFormattedText('<output>A.</output> No: <output>Hi there.', 'hi')).toEqual({
      text: 'A.',
      usedFallback: false,
      tagIssue: 'unclosed_block',
    });
  });

  it('uses the corrected answer when it was cut off inside its closing tag', () => {
    expect(extractFormattedText('<output>A.</output> No: <output>Hi there.</outp', 'hi')).toEqual({
      text: 'Hi there.',
      usedFallback: false,
      tagIssue: 'multiple_blocks',
    });
  });

  it.each([
    ['</outp', '<output>Hi there.</outp'],
    ['a line break and </output', '<output>Hi there.\n</output'],
  ])('completes a tagged reply cut off inside its closing tag (%s)', (_, response) => {
    expect(extractFormattedText(response, 'hi there')).toEqual({
      text: 'Hi there.',
      usedFallback: false,
      tagIssue: 'trailing_tag',
    });
  });

  it.each([
    ['</', 'Hi there.</'],
    ['a space and </', 'Hi there. </'],
    ['</outp', 'Hi there.</outp'],
    ['</inp', 'Hi there.</inp'],
    ['a closing </input>', 'Hi there.</input>'],
    ['a cut-off opening tag', 'Hi there.<outp'],
  ])('removes a prompt tag left at the end (%s)', (_, response) => {
    expect(extractFormattedText(response, 'hi there')).toEqual({
      text: 'Hi there.',
      usedFallback: false,
      untagged: true,
      tagIssue: 'trailing_tag',
    });
  });

  it.each([
    ['an <input> placeholder', '「<input>」の部分を説明してください。'],
    ['a whole opening tag at the end', 'Hi there.<input>'],
    ['an <output> inside the text', '<output>Wrap it in <output></output> tags.</output>'],
    ['self-correction fields', 'Send it to [mistaken_text: Bob] -> [replacement: Ana].'],
    [
      'an example after the answer',
      '<output>Hi there.</output>\n### Example\n<input>foo bar</input>\n<output>Foo bar.</output>',
    ],
  ])('falls back when prompt structure leaks into the text: %s', (_, response) => {
    expect(extractFormattedText(response, 'hi there')).toEqual({
      text: 'hi there',
      usedFallback: true,
      reason: 'prompt_leak',
    });
  });

  it('leaves other tags to the caller', () => {
    expect(extractFormattedText('<result>Hi there.', 'hi')).toEqual({
      text: '<result>Hi there.',
      usedFallback: false,
      untagged: true,
    });
  });

  it.each([
    ['a bare "<"', '<output>Use x < </output>', 'Use x < '],
    ['"<" and one letter in a block', '<output>Price is 3 <i</output>', 'Price is 3 <i'],
  ])('keeps text that only looks like a tag: %s', (_, response, text) => {
    expect(extractFormattedText(response, 'hi')).toEqual({ text, usedFallback: false });
  });

  it.each([
    ['a closing tag without the opening one', 'Hi there.</output>', 'Hi there.'],
    ['no tag', ' Hi there.', ' Hi there.'],
  ])('returns the text and marks it untagged: %s', (_, response, text) => {
    expect(extractFormattedText(response, 'hi there')).toEqual({
      text,
      usedFallback: false,
      untagged: true,
    });
  });

  it.each([
    ['<output>Hi there.', 'malformed_tags'],
    ['</output> <output>Hi there.', 'malformed_tags'],
    ['', 'empty_content'],
    ['<output></output>', 'empty_content'],
    ['  \n', 'whitespace_only'],
    ['<output>  </output>', 'whitespace_only'],
  ])('falls back to the original text: %j → %s', (response, reason) => {
    expect(extractFormattedText(response, 'hi there')).toEqual({
      text: 'hi there',
      usedFallback: true,
      reason,
    });
  });
});

describe('hasTextToFormat', () => {
  it.each([
    ['', false],
    [' \n', false],
    ['...', false],
    ['。', false],
    ['hi', true],
    ['7', true],
    ['はい。', true],
  ])('%j → %s', (text, expected) => {
    expect(hasTextToFormat(text)).toBe(expected);
  });
});
