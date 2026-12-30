import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseQuestions } from '../public/questions.js';

const q = (text, answer = '') => ({ text, answer });

test('a pasted list: pipes, tabs, numbering, blank lines and no answer', () => {
  assert.deepEqual(parseQuestions('1. Biggest planet? | Jupiter\r\n\r\n2) Red, white and?\tBlue\nNo answer\n1984 was written by? | Orwell'),
    [q('Biggest planet?', 'Jupiter'), q('Red, white and?', 'Blue'), q('No answer'), q('1984 was written by?', 'Orwell')]);
  assert.deepEqual(parseQuestions(' \n '), []);
});

test('CSV: header, quotes, commas, line breaks and the round column', () => {
  assert.deepEqual(parseQuestions('\uFEFFQuestion,Answer\n"Who said ""Hi, there""?",Bob,Film,,extra\n"Two\nlines",x\n', { csv: true }),
    [{ ...q('Who said "Hi, there"?', 'Bob'), round: 'Film' }, q('Two\nlines', 'x')]);
});

test('rounds: headings in a list, or a third column', () => {
  assert.deepEqual(parseQuestions('Warm up?\n# Space\nBiggest planet? | Jupiter\n## Art \nWho?\tPicasso\n#1 hit of 1984? | Relax'), [
    q('Warm up?'), { ...q('Biggest planet?', 'Jupiter'), round: 'Space' },
    { ...q('Who?', 'Picasso'), round: 'Art' }, { ...q('#1 hit of 1984?', 'Relax'), round: 'Art' },
  ]);
  assert.deepEqual(parseQuestions('question,answer,round\nWho?,Bob,Art', { csv: true }), [{ ...q('Who?', 'Bob'), round: 'Art' }]);
});

test('hints: a fourth column, with or without a round', () => {
  const hinted = { ...q('Who?', 'Bob'), hint: 'Builder' };
  assert.deepEqual(parseQuestions('Who? | Bob | | Builder\n# Art\nWho? | Bob | | Builder'), [hinted, { ...hinted, round: 'Art' }]);
  assert.deepEqual(parseQuestions('question,answer,round,hint\nWho?,Bob,Art,Builder', { csv: true }), [{ ...hinted, round: 'Art' }]);
});
