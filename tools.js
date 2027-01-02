// The ways an AI may change a quiz, shared by the MCP server (mcp.js) and the
// built-in assistant (agent.js). Each is plain code with checked arguments, and
// each is handed one quiz, so it cannot reach any other.
import * as z from 'zod';
import { THEMES } from './public/themes.js';
import { MAX_QUESTIONS, MAX_ROUNDS, cleanText } from './quiz.js';

// Too long is refused rather than cut short, so nothing goes missing unnoticed.
const words = (max) => z.string().min(1).max(max).refine((s) => cleanText(s, max), 'Must contain some text');
export const title = words(60);
export const theme = z.enum(Object.keys(THEMES)).describe('How the TV looks');
export const roundName = words(40);
const roundId = z.string().describe('A round id from get_quiz');
const position = z.int().min(1).describe('Where it goes, counting from 1. Past the end means last');
const answer = z.string().max(200);
const hint = z.string().max(200);
const question = z.object({
  question: words(300),
  answer: answer.optional().describe('Shown once the question ends'),
  hint: hint.optional().describe('Only the quiz master sees it unless they choose to show it during the question'),
});
export const questions = z.array(question).max(MAX_QUESTIONS);

export const readOnly = { readOnlyHint: true, openWorldHint: false };
export const adds = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const changes = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };

export const roundView = (quiz, round) => ({
  id: round.id,
  position: quiz.rounds.indexOf(round) + 1,
  name: quiz.roundTitle(round),
  questions: round.questions.map((q) => ({ id: q.id, question: q.text, answer: q.answer, hint: q.hint ?? '', asked: q.asked })),
});

// ---- finding things, with errors that say what to do next ----

const findRound = (quiz, id) => {
  const round = quiz.rounds.find((r) => r.id === id);
  if (!round) throw new Error(`There is no round with the id ${id}. get_quiz shows the ids.`);
  return round;
};
const roundOf = (quiz, id) => {
  const round = quiz.rounds.find((r) => r.questions.some((q) => q.id === id));
  if (!round) throw new Error(`There is no question with the id ${id}. get_quiz shows the ids.`);
  return round;
};
// Checked before anything changes, so a refused edit is not half made.
export const checkRoom = (already, adding) => {
  if (already + adding > MAX_QUESTIONS) {
    throw new Error(`A quiz can have ${MAX_QUESTIONS} questions. This one has ${already}, so ${adding} more will not fit. Nothing was changed.`);
  }
};
export const fill = (quiz, round, list = []) => {
  for (const q of list) quiz.addQuestion(q.question, q.answer, round.id, q.hint);
};

// `run` returns what is worth showing, or nothing for a summary of the quiz.
export const EDIT_TOOLS = [
  {
    name: 'update_quiz',
    description: 'Changes the title or TV theme of a quiz.',
    annotations: changes,
    input: { title: title.optional(), theme: theme.optional() },
    run(quiz, args) {
      if (args.title) quiz.setTitle(args.title);
      quiz.setTheme(args.theme);
    },
  },
  {
    name: 'add_round',
    description: 'Adds a round to a quiz, with its questions if you have them.',
    annotations: adds,
    input: { name: roundName, questions: questions.optional(), position: position.optional() },
    run(quiz, args) {
      checkRoom(quiz.allQuestions.length, args.questions?.length ?? 0);
      // A new quiz holds one blank round, there to be used first.
      const [first] = quiz.rounds;
      const blank = quiz.rounds.length === 1 && quiz.phase === 'lobby' && !first.name && !first.questions.length;
      if (blank) quiz.renameRound(first.id, args.name);
      const round = blank ? first : quiz.addRound(args.name);
      if (!round) throw new Error(`A quiz can have ${MAX_ROUNDS} rounds, and this one is full.`);
      fill(quiz, round, args.questions);
      if (args.position) quiz.moveRound(round.id, args.position);
      return { round: roundView(quiz, round) };
    },
  },
  {
    name: 'update_round',
    description: 'Renames a round or moves it to another place in the running order.',
    annotations: changes,
    input: { roundId, name: roundName.optional(), position: position.optional() },
    run(quiz, args) {
      const round = findRound(quiz, args.roundId);
      if (args.name) quiz.renameRound(round.id, args.name);
      if (args.position) quiz.moveRound(round.id, args.position);
      return { rounds: quiz.rounds.map((r, i) => ({ id: r.id, position: i + 1, name: quiz.roundTitle(r) })) };
    },
  },
  {
    name: 'remove_round',
    description: 'Removes a round and all its questions. This cannot be undone.',
    annotations: changes,
    input: { roundId },
    run(quiz, args) {
      const round = findRound(quiz, args.roundId);
      quiz.removeRound(round.id);
      if (quiz.rounds.includes(round)) {
        throw new Error(quiz.rounds.length === 1
          ? 'A quiz needs at least one round. Add another first, or change this one.'
          : 'That round is being played, so it cannot be removed.');
      }
    },
  },
  {
    name: 'add_questions',
    description: 'Adds questions to a round.',
    annotations: adds,
    input: { roundId, questions: questions.min(1), position: position.optional().describe('Where the first one goes in the round, counting from 1. The end if left out') },
    run(quiz, args) {
      const round = findRound(quiz, args.roundId);
      checkRoom(quiz.allQuestions.length, args.questions.length);
      const before = round.questions.length;
      fill(quiz, round, args.questions);
      if (args.position) {
        round.questions.slice(before).forEach((q, i) => quiz.moveQuestion(q.id, round.id, args.position + i));
      }
      return { round: roundView(quiz, round) };
    },
  },
  {
    name: 'update_question',
    description: 'Changes the wording, answer or hint of a question, or moves it within its round or to another round.',
    annotations: changes,
    input: {
      questionId: z.string().describe('A question id from get_quiz'),
      question: words(300).optional(),
      answer: answer.optional().describe('Empty removes the answer'),
      hint: hint.optional().describe('Empty removes the hint'),
      roundId: roundId.optional().describe('The round to move it to'),
      position: position.optional(),
    },
    run(quiz, args) {
      const from = roundOf(quiz, args.questionId);
      const to = args.roundId ? findRound(quiz, args.roundId) : from;
      quiz.editQuestion(args.questionId, { text: args.question, answer: args.answer, hint: args.hint });
      if (to !== from || args.position) quiz.moveQuestion(args.questionId, to.id, args.position);
      return { round: roundView(quiz, to) };
    },
  },
  {
    name: 'remove_questions',
    description: 'Removes questions from a quiz. This cannot be undone.',
    annotations: changes,
    input: { questionIds: z.array(z.string()).min(1).max(MAX_QUESTIONS).describe('Question ids from get_quiz') },
    run(quiz, args) {
      for (const id of args.questionIds) roundOf(quiz, id); // all of them, or none
      for (const id of args.questionIds) quiz.removeQuestion(id);
    },
  },
];
