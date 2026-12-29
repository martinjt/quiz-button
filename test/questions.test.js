import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseQuestions } from '../public/questions.js';

const q = (text, answer = '') => ({ text, answer });

test('a pasted list: pipes, tabs, numbering, blank lines and no answer', () => {
  assert.deepEqual(parseQuestions('1. Biggest planet? | Jupiter\r\n\r\n2) Red, white and?\tBlue\nNo answer\n1984 was written by? | Orwell'),
    [q('Biggest planet?', 'Jupiter'), q('Red, white and?', 'Blue'), q('No answer'), q('1984 was written by?', 'Orwell')]);
  assert.deepEqual(parseQuestions(' \n '), []);
});

test('CSV: header, quotes, commas, line breaks and extra columns', () => {
  assert.deepEqual(parseQuestions('\uFEFFQuestion,Answer\n"Who said ""Hi, there""?",Bob,extra\n"Two\nlines",x\n', { csv: true }),
    [q('Who said "Hi, there"?', 'Bob'), q('Two\nlines', 'x')]);
});
