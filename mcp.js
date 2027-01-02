// Lets an AI agent prepare quizzes over MCP. Like the site, anyone can create a
// quiz, and changing one takes its key, which agents know as its token.
// It writes quizzes; it does not play them.
import { toNodeHandler } from '@modelcontextprotocol/node';
import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import { SpanStatusCode, trace } from '@opentelemetry/api';
import * as z from 'zod';
import { MAX_QUESTIONS, MAX_ROUNDS } from './quiz.js';
import { EDIT_TOOLS, adds, checkRoom, fill, questions, readOnly, roundName, roundView, theme, title } from './tools.js';

const MAX_BODY_BYTES = 512 * 1024; // room for a full quiz
const tracer = trace.getTracer('quiz');

const INSTRUCTIONS = `Prepares quizzes for a live quiz buzzer. A quiz has rounds, and each round has questions with answers.
A question can also have a hint. The quiz master decides during the question whether to show it to everyone, so do not give the answer away in it.
Create a whole quiz in one go with create_quiz. It returns a code and a token. Keep both: every other tool needs them, and the token cannot be recovered.
To edit a quiz, call get_quiz first for the ids of its rounds and questions. For a quiz made on the website, the user can find both in their quiz master link, which ends /host/CODE#TOKEN.
Give the user the hostUrl of a quiz you create: it is how they run it, and anyone who has it controls the quiz, so do not share it, or the token, more widely.
A quiz is deleted after 48 hours without activity (see expiresAt), so tell the user if they are planning further ahead. Any edit restarts the clock.
Edits show up straight away, even while the quiz is being played. An edit to the question on screen only shows the next time it is played.`;

const code = z.string().regex(/^[A-Za-z]{4}$/).describe('The four-letter quiz code');
const token = z.string().describe('The token create_quiz returned with the code');

export function createMcp({ version, publicUrl, quizzes, createQuiz, sameKey, edited, expiresAt }) {
  // ---- what the agent sees ----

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

  // The same answer either way, so it does not reveal which codes are in use.
  const findQuiz = (args) => {
    const quiz = quizzes.get(args.code.toUpperCase());
    if (!quiz || !sameKey(args.token, quiz.hostKey)) {
      throw new Error('There is no quiz with that code and token. Check both. It may also have expired.');
    }
    return quiz;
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

    for (const { name, description, annotations, input, run } of EDIT_TOOLS) {
      tool(name, description, annotations, { code, token, ...input }, (args) => {
        const quiz = findQuiz(args);
        const result = run(quiz, args);
        edited(quiz);
        return result ? { code: quiz.code, ...result } : summary(quiz);
      });
    }

    return server;
  }

  const onerror = (error) => console.error('MCP:', error.message);
  const handler = createMcpHandler(build, { onerror, maxRequestBodySize: MAX_BODY_BYTES });
  return { handle: toNodeHandler(handler, { onerror, maxRequestBodySize: MAX_BODY_BYTES }), close: handler.close };
}
