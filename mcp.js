// Lets an AI agent prepare quizzes over MCP. Like the site, anyone can create a
// quiz, and changing one takes its key, which agents know as its token.
// It writes quizzes; it does not play them.
import { toNodeHandler } from '@modelcontextprotocol/node';
import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import { SpanStatusCode, trace } from '@opentelemetry/api';
import * as z from 'zod';
import { THEMES } from './public/themes.js';
import { MAX_QUESTIONS, MAX_ROUNDS, cleanText } from './quiz.js';

const MAX_BODY_BYTES = 512 * 1024; // room for a full quiz
const tracer = trace.getTracer('quiz');

const INSTRUCTIONS = `Prepares quizzes for a live quiz buzzer. A quiz has rounds, and each round has questions with answers.
A question can also have a hint. The quiz master decides during the question whether to show it to everyone, so do not give the answer away in it.
Create a whole quiz in one go with create_quiz. It returns a code and a token. Keep both: every other tool needs them, and the token cannot be recovered.
To edit a quiz, call get_quiz first for the ids of its rounds and questions. For a quiz made on the website, the user can find both in their quiz master link, which ends /host/CODE#TOKEN.
Give the user the hostUrl of a quiz you create: it is how they run it, and anyone who has it controls the quiz, so do not share it, or the token, more widely.
A quiz is deleted after 48 hours without activity (see expiresAt), so tell the user if they are planning further ahead. Any edit restarts the clock.
Edits show up straight away, even while the quiz is being played. An edit to the question on screen only shows the next time it is played.`;

// Too long is refused rather than cut short, so nothing goes missing unnoticed.
const words = (max) => z.string().min(1).max(max).refine((s) => cleanText(s, max), 'Must contain some text');
const code = z.string().regex(/^[A-Za-z]{4}$/).describe('The four-letter quiz code');
const token = z.string().describe('The token create_quiz returned with the code');
const title = words(60);
const theme = z.enum(Object.keys(THEMES)).describe('How the TV looks');
const roundName = words(40);
const roundId = z.string().describe('A round id from get_quiz');
const position = z.int().min(1).describe('Where it goes, counting from 1. Past the end means last');
const answer = z.string().max(200);
const hint = z.string().max(200);
const question = z.object({
  question: words(300),
  answer: answer.optional().describe('Shown once the question ends'),
  hint: hint.optional().describe('Only the quiz master sees it unless they choose to show it during the question'),
});
const questions = z.array(question).max(MAX_QUESTIONS);

const readOnly = { readOnlyHint: true, openWorldHint: false };
const adds = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const changes = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };

export function createMcp({ version, publicUrl, quizzes, createQuiz, sameKey, edited, expiresAt }) {
  // ---- what the agent sees ----

  const roundView = (quiz, round) => ({
    id: round.id,
    position: quiz.rounds.indexOf(round) + 1,
    name: quiz.roundTitle(round),
    questions: round.questions.map((q) => ({ id: q.id, question: q.text, answer: q.answer, hint: q.hint ?? '', asked: q.asked })),
  });
  const summary = (quiz) => ({
    code: quiz.code,
    title: quiz.title,
    theme: quiz.theme,
    phase: quiz.phase,
    players: quiz.players.length,
    rounds: quiz.rounds.length,
    questions: quiz.allQuestions.length,
    expiresAt: new Date(expiresAt(quiz)).toISOString(),
  });
  const fullView = (quiz, baseUrl) => ({
    ...summary(quiz),
    hostUrl: `${baseUrl}/host/${quiz.code}#${quiz.hostKey}`,
    tvUrl: `${baseUrl}/tv/${quiz.code}`,
    joinUrl: `${baseUrl}/${quiz.code}`,
    rounds: quiz.rounds.map((r) => roundView(quiz, r)),
  });

  // ---- finding things, with errors that say what to do next ----

  // The same answer either way, so it does not reveal which codes are in use.
  const findQuiz = (args) => {
    const quiz = quizzes.get(args.code.toUpperCase());
    if (!quiz || !sameKey(args.token, quiz.hostKey)) {
      throw new Error('There is no quiz with that code and token. Check both. It may also have expired.');
    }
    return quiz;
  };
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
  const checkRoom = (already, adding) => {
    if (already + adding > MAX_QUESTIONS) {
      throw new Error(`A quiz can have ${MAX_QUESTIONS} questions. This one has ${already}, so ${adding} more will not fit. Nothing was changed.`);
    }
  };
  const fill = (quiz, round, list = []) => {
    for (const q of list) quiz.addQuestion(q.question, q.answer, round.id, q.hint);
  };

  function build({ requestInfo }) {
    const headers = requestInfo?.headers;
    const scheme = headers?.get('x-forwarded-proto')?.startsWith('https') ? 'https' : 'http';
    const baseUrl = publicUrl || `${scheme}://${headers?.get('host') ?? 'localhost'}`;
    const server = new McpServer({ name: 'thingamaquiz', version }, { instructions: INSTRUCTIONS });

    // Errors thrown by `run` reach the agent as tool errors. Like the websocket
    // spans, these never record names, questions or keys.
    const tool = (name, description, annotations, input, run) => {
      server.registerTool(name, { description, annotations, inputSchema: z.strictObject(input) }, (args) =>
        tracer.startActiveSpan(`mcp ${name}`, (span) => {
          try {
            const result = run(args);
            const quizCode = args.code?.toUpperCase() ?? result.code;
            if (quizCode) span.setAttribute('quiz.code', quizCode);
            return { content: [{ type: 'text', text: JSON.stringify(result) }] };
          } catch (error) {
            span.setStatus({ code: SpanStatusCode.ERROR });
            throw error;
          } finally {
            span.end();
          }
        }));
    };

    tool('get_quiz', 'Shows a quiz with all its rounds, questions, answers, hints, ids and links.', readOnly, { code, token },
      (args) => fullView(findQuiz(args), baseUrl));

    tool('create_quiz', `Creates a quiz with its rounds and questions, up to ${MAX_ROUNDS} rounds and ${MAX_QUESTIONS} questions in all. Returns its code, the token needed to edit it, and the links to run, show and join it.`, adds, {
      title,
      theme: theme.optional(),
      rounds: z.array(z.object({
        name: roundName.optional().describe('"Round 1" and so on if left out'),
        questions: questions.optional().describe('Leave out for a round the quiz master will read from their own notes'),
      })).max(MAX_ROUNDS).optional().describe('In the order they will be played'),
    }, (args) => {
      const rounds = args.rounds ?? [];
      checkRoom(0, rounds.reduce((n, r) => n + (r.questions?.length ?? 0), 0));
      const quiz = createQuiz(args.title);
      if (!quiz) throw new Error('Too many quizzes are running. Try again later.');
      quiz.setTheme(args.theme);
      rounds.forEach(({ name = '', questions: list }, i) => {
        // Every quiz starts with a blank round, which becomes the first one.
        if (i === 0) quiz.renameRound(quiz.rounds[0].id, name);
        fill(quiz, i === 0 ? quiz.rounds[0] : quiz.addRound(name), list);
      });
      return { token: quiz.hostKey, ...fullView(quiz, baseUrl) };
    });

    tool('update_quiz', 'Changes the title or TV theme of a quiz.', changes, { code, token, title: title.optional(), theme: theme.optional() }, (args) => {
      const quiz = findQuiz(args);
      if (args.title) quiz.setTitle(args.title);
      quiz.setTheme(args.theme);
      edited(quiz);
      return summary(quiz);
    });

    tool('add_round', 'Adds a round to a quiz, with its questions if you have them.', adds, {
      code, token, name: roundName, questions: questions.optional(), position: position.optional(),
    }, (args) => {
      const quiz = findQuiz(args);
      checkRoom(quiz.allQuestions.length, args.questions?.length ?? 0);
      // A new quiz holds one blank round, there to be used first.
      const [first] = quiz.rounds;
      const blank = quiz.rounds.length === 1 && quiz.phase === 'lobby' && !first.name && !first.questions.length;
      if (blank) quiz.renameRound(first.id, args.name);
      const round = blank ? first : quiz.addRound(args.name);
      if (!round) throw new Error(`A quiz can have ${MAX_ROUNDS} rounds, and this one is full.`);
      fill(quiz, round, args.questions);
      if (args.position) quiz.moveRound(round.id, args.position);
      edited(quiz);
      return { code: quiz.code, round: roundView(quiz, round) };
    });

    tool('update_round', 'Renames a round or moves it to another place in the running order.', changes, {
      code, token, roundId, name: roundName.optional(), position: position.optional(),
    }, (args) => {
      const quiz = findQuiz(args);
      const round = findRound(quiz, args.roundId);
      if (args.name) quiz.renameRound(round.id, args.name);
      if (args.position) quiz.moveRound(round.id, args.position);
      edited(quiz);
      return { code: quiz.code, rounds: quiz.rounds.map(({ id }, i) => ({ id, position: i + 1, name: quiz.roundTitle(quiz.rounds[i]) })) };
    });

    tool('remove_round', 'Removes a round and all its questions. This cannot be undone.', changes, { code, token, roundId }, (args) => {
      const quiz = findQuiz(args);
      const round = findRound(quiz, args.roundId);
      quiz.removeRound(round.id);
      if (quiz.rounds.includes(round)) {
        throw new Error(quiz.rounds.length === 1
          ? 'A quiz needs at least one round. Add another first, or change this one.'
          : 'That round is being played, so it cannot be removed.');
      }
      edited(quiz);
      return summary(quiz);
    });

    tool('add_questions', 'Adds questions to a round.', adds, {
      code, token, roundId, questions: questions.min(1), position: position.optional().describe('Where the first one goes in the round, counting from 1. The end if left out'),
    }, (args) => {
      const quiz = findQuiz(args);
      const round = findRound(quiz, args.roundId);
      checkRoom(quiz.allQuestions.length, args.questions.length);
      const before = round.questions.length;
      fill(quiz, round, args.questions);
      if (args.position) {
        round.questions.slice(before).forEach((q, i) => quiz.moveQuestion(q.id, round.id, args.position + i));
      }
      edited(quiz);
      return { code: quiz.code, round: roundView(quiz, round) };
    });

    tool('update_question', 'Changes the wording, answer or hint of a question, or moves it within its round or to another round.', changes, {
      code,
      token,
      questionId: z.string().describe('A question id from get_quiz'),
      question: words(300).optional(),
      answer: answer.optional().describe('Empty removes the answer'),
      hint: hint.optional().describe('Empty removes the hint'),
      roundId: roundId.optional().describe('The round to move it to'),
      position: position.optional(),
    }, (args) => {
      const quiz = findQuiz(args);
      const from = roundOf(quiz, args.questionId);
      const to = args.roundId ? findRound(quiz, args.roundId) : from;
      quiz.editQuestion(args.questionId, { text: args.question, answer: args.answer, hint: args.hint });
      if (to !== from || args.position) quiz.moveQuestion(args.questionId, to.id, args.position);
      edited(quiz);
      return { code: quiz.code, round: roundView(quiz, to) };
    });

    tool('remove_questions', 'Removes questions from a quiz. This cannot be undone.', changes, {
      code, token, questionIds: z.array(z.string()).min(1).max(MAX_QUESTIONS).describe('Question ids from get_quiz'),
    }, (args) => {
      const quiz = findQuiz(args);
      for (const id of args.questionIds) roundOf(quiz, id); // all of them, or none
      for (const id of args.questionIds) quiz.removeQuestion(id);
      edited(quiz);
      return summary(quiz);
    });

    return server;
  }

  const onerror = (error) => console.error('MCP:', error.message);
  const handler = createMcpHandler(build, { onerror, maxRequestBodySize: MAX_BODY_BYTES });
  return { handle: toNodeHandler(handler, { onerror, maxRequestBodySize: MAX_BODY_BYTES }), close: handler.close };
}
