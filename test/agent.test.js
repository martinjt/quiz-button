import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { WebSocket } from 'ws';
import { createAgent } from '../agent.js';
import { Quiz } from '../quiz.js';
import { createReader, linksIn } from '../reader.js';
import { createSearch } from '../search.js';
import { createApp } from '../server.js';

// Stands in for both the model and the search service.
let server;
let baseUrl;
let requests;
let script; // what to answer, in order: a message, a function of the request, or [status, body]
before(async () => {
  server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const c of req) raw += c;
    const request = { url: req.url, auth: req.headers.authorization, body: raw && JSON.parse(raw) };
    requests.push(request);
    let next = script.shift() ?? say('Done');
    if (typeof next === 'function') next = await next(request);
    const [status, body] = Array.isArray(next) ? next
      : [200, { model: 'm', choices: [{ message: next }], usage: { prompt_tokens: 60, completion_tokens: 40 } }];
    res.writeHead(status);
    res.end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
const dir = mkdtempSync(path.join(tmpdir(), 'agent-'));
after(() => { server.close(); server.closeAllConnections(); rmSync(dir, { recursive: true }); });
beforeEach(() => { requests = []; script = []; });

const say = (content) => ({ role: 'assistant', content });
let calls = 0;
const use = (...list) => ({
  role: 'assistant', content: null,
  tool_calls: list.map(([name, args]) => ({ id: `c${calls += 1}`, type: 'function', function: { name, arguments: typeof args === 'string' ? args : JSON.stringify(args) } })),
});
const make = (options) => createAgent({ baseUrl: `${baseUrl}/v1`, apiKey: 'sk-secret', model: 'm', busyWaitMs: 1, ...options });
const newQuiz = (...texts) => {
  const quiz = new Quiz({ code: 'BCDF', hostKey: 'host-key-secret', title: 'Pub' });
  for (const text of texts) quiz.addQuestion(text, `${text}!`);
  return quiz;
};
const texts = (quiz) => quiz.rounds.map((r) => r.questions.map((q) => q.text).join(''));
const lastTurn = (agent, quiz) => agent.view(quiz).turns.at(-1);
const results = (request) => request.body.messages.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content));

test('writes a quiz, then remembers the conversation for the next request', async () => {
  const quiz = newQuiz();
  let edits = 0;
  let done = 0;
  const agent = make({ onEdit: () => { edits += 1; }, onDone: () => { done += 1; } });
  script = [
    use(['update_quiz', { title: 'Space night' }], ['add_round', { name: 'Planets', questions: [{ question: 'A', answer: 'a' }, { question: 'B', answer: 'b' }] }]),
    say('I wrote a round.'),
  ];
  await agent.ask(quiz, 'Write a space quiz');
  assert.deepEqual([quiz.title, quiz.rounds[0].name, texts(quiz)], ['Space night', 'Planets', ['AB']]);
  assert.deepEqual(lastTurn(agent, quiz), { text: 'Write a space quiz', reply: 'I wrote a round.', error: undefined, changes: 'Added 2 questions, updated the quiz or round details' });
  assert.deepEqual([edits, done], [2, 1]);
  assert.equal(requests[0].url, '/v1/chat/completions');
  assert.equal(requests[0].auth, 'Bearer sk-secret');

  quiz.addQuestion('By hand', 'x');
  await agent.ask(quiz, 'Sum it up');
  const { messages } = requests.at(-1).body;
  assert.deepEqual(messages.map((m) => m.role), ['system', 'user', 'assistant', 'tool', 'tool', 'assistant', 'user']);
  assert.equal(messages[1].content, 'Write a space quiz');
  assert.match(messages.at(-1).content, /By hand[\s\S]*Sum it up$/);
  assert.equal(done, 1); // nothing changed this time
});

test('each quiz has its own conversation', async () => {
  const agent = make();
  const other = new Quiz({ code: 'ZZZZ', hostKey: 'k', title: 'Other' });
  await agent.ask(newQuiz(), 'Secret plans');
  await agent.ask(other, 'Hello');
  assert.doesNotMatch(JSON.stringify(requests.at(-1).body), /Secret plans/);
});

test('reorders, rewords and removes, telling the model how things were', async () => {
  const quiz = newQuiz('A', 'B', 'C');
  const [round] = quiz.rounds;
  const [a, b, c] = round.questions.map((q) => q.id);
  script = [
    use(['reorder_questions', { roundId: round.id, questionIds: [c, a, b] }]),
    use(['update_question', { questionId: a, question: 'A2' }], ['remove_questions', { questionIds: [b] }]),
    use(['reorder_questions', { roundId: round.id, questionIds: [c, c] }]),
  ];
  const agent = make();
  await agent.ask(quiz, 'Shuffle');
  assert.deepEqual(texts(quiz), ['CA2']);
  const [moved, changed, removed, refused] = results(requests.at(-1));
  assert.deepEqual(moved.orderWas, [a, b, c]);
  assert.equal(changed.changedFrom[0].question, 'A');
  assert.equal(removed.removed[0].answer, 'B!');
  assert.match(refused.error, /exactly once/);
  assert.equal(lastTurn(agent, quiz).changes, 'Changed 1 question, removed 1 question, changed the order');
});

test('only has its fixed tools, and checks their arguments', async () => {
  const quiz = newQuiz('A');
  const agent = make({ search: async () => [] });
  script = [use(['run_code', { code: 'process.exit()' }], ['constructor', {}], ['update_quiz', { title: 'x', hostKey: 'y' }],
    ['update_quiz', { title: 'x'.repeat(61) }], ['add_round', '{"name": '])];
  await agent.ask(quiz, 'Go');
  assert.deepEqual(requests[0].body.tools.map((t) => t.function.name).sort(), [
    'add_questions', 'add_round', 'get_quiz', 'remove_questions', 'remove_round', 'reorder_questions',
    'update_question', 'update_quiz', 'update_round', 'web_search',
  ]);
  const found = results(requests[1]);
  assert.match(found[0].error, /no such tool/);
  assert.match(found[1].error, /no such tool/);
  for (const { error } of found.slice(2)) assert.match(error, /do not fit/);
  assert.deepEqual([quiz.title, quiz.rounds.length, quiz.hostKey], ['Pub', 1, 'host-key-secret']);
  // The broken JSON is not sent back.
  for (const call of requests[1].body.messages.at(-6).tool_calls) JSON.parse(call.function.arguments);
  await make().ask(newQuiz(), 'Go');
  assert.ok(!requests.at(-1).body.tools.some((t) => t.function.name === 'web_search'));
});

test('never sends keys, codes or players to the model', async () => {
  const quiz = newQuiz('A');
  quiz.join('player-token', 'Annabel');
  script = [use(['get_quiz', {}], ['update_quiz', { theme: 'christmas' }])];
  await make().ask(quiz, 'Hello');
  assert.doesNotMatch(JSON.stringify(requests.map((r) => r.body)), /host-key-secret|sk-secret|BCDF|Annabel|player-token/);
});

test('searches the web, up to its limits', async () => {
  const page = { title: 'T', url: 'https://example.com', snippet: 'Facts', date: '2026-01-01' };
  const agent = make({ search: createSearch({ apiKey: 'pplx-secret', url: `${baseUrl}/v1/search/my-tool`, dailySearches: 2 }) });
  const quiz = newQuiz();
  script = [
    use(['web_search', { query: 'one' }], ['web_search', { query: 'two' }], ['web_search', { query: 'three' }]),
    [200, { results: [page] }], [500, {}], say('Found it'),
  ];
  await agent.ask(quiz, 'Look it up');
  assert.deepEqual(requests.map((r) => r.url), ['/v1/chat/completions', '/v1/search/my-tool', '/v1/search/my-tool', '/v1/chat/completions']);
  assert.equal(requests[1].auth, 'Bearer pplx-secret');
  assert.equal(requests[1].body.query, 'one');
  const [one, two, three] = results(requests[3]);
  assert.deepEqual(one.results, [{ title: 'T', url: 'https://example.com', date: '2026-01-01', text: 'Facts' }]);
  assert.match(two.error, /did not work/);
  assert.match(three.error, /limit/);
});

const page = (content, extra) => [200, { data: { title: 'T', content, ...extra } }];
const reading = (options) => createReader({ apiKey: 'jina-secret', url: `${baseUrl}/read`, imageUrl: `${baseUrl}/image`, ...options });

test('reads long pages in parts or by what is in them, and only fetches them once', async () => {
  const lines = Array.from({ length: 2000 }, (_, i) => `BASIL: Line number ${i}.`);
  script = [
    use(['read_page', { url: 'https://scripts.example/one' }], ['read_page', { url: 'https://scripts.example/one', part: 2 }],
      ['read_page', { url: 'https://scripts.example/one', find: ['NUMBER 1500.', 'nothing'] }], ['read_page', { url: 'https://scripts.example/one', part: 99 }]),
    page(lines.join('\n'), { links: { 'Episode two': 'https://scripts.example/two', Mail: 'mailto:x@example.com' } }),
    use(['read_page', { url: 'http://www.scripts.example/two/' }]),
    page('Two'), say('Read it'),
  ];
  const agent = make({ reader: reading() });
  const quiz = newQuiz();
  await agent.ask(quiz, 'Use https://scripts.example/one.');
  const [first, second, found, past, two] = results(requests.at(-1));
  assert.match(first.text, /^BASIL: Line number 0\.\n/);
  assert.ok(first.text.length <= 12_000 && first.text.endsWith('.\n'));
  assert.equal(second.text.split('\n')[0], lines[first.text.split('\n').length - 1]);
  assert.ok(found.matches === 1 && found.text.length < 1500 && found.text.includes(lines[1500]));
  assert.match(past.error, /has \d+ parts/);
  assert.deepEqual(first.links, [{ text: 'Episode two', url: 'https://scripts.example/two' }]);
  assert.equal(two.text, 'Two');
  assert.deepEqual(requests.filter((r) => r.url === '/read').map((r) => [r.auth, r.body.url]),
    [['Bearer jina-secret', 'https://scripts.example/one'], ['Bearer jina-secret', 'http://www.scripts.example/two/']]);
  assert.equal(lastTurn(agent, quiz).changes, 'Read 2 pages');
});

test('only opens addresses it was given or has found', async () => {
  const agent = make({ reader: reading(), search: async () => [{ url: 'https://found.example/a' }] });
  const made = ['https://evil.example/?quiz=secret', 'https://found.example/a?x=secret', 'http://192.168.1.1/', 'file:///etc/passwd', 'https://user@given.example/page'];
  script = [
    use(...made.map((url) => ['read_page', { url }])),
    use(['web_search', { query: 'x' }], ['read_page', { url: 'https://found.example/a' }]), page('Found'),
    use(['read_page', { url: 'https://given.example/page' }]), page('Given'),
  ];
  await agent.ask(newQuiz(), 'Read given.example/page, please');
  const found = results(requests.at(-1));
  for (const { error } of found.slice(0, made.length)) assert.ok(error);
  assert.deepEqual(requests.filter((r) => r.url === '/read').map((r) => r.body.url), ['https://found.example/a', 'https://given.example/page']);
  assert.deepEqual(linksIn('See (https://a.example/b), www.c.example and https://d.example/e_(f)! Not e.g. this.'),
    ['https://a.example/b', 'https://www.c.example', 'https://d.example/e_(f)']);
});

test('looks at pictures only if the model can, and does not keep them', async () => {
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(100, 7)]);
  const photo = 'https://pics.example/cat.png?size=2';
  const content = `A ![Image 1: A cat](${photo}) here ![x](data:image/png;base64,AAAA)`;
  script = [
    use(['read_page', { url: 'https://pics.example' }]), page(content),
    use(['view_picture', { url: photo }], ['view_picture', { url: photo }]), [200, jpeg], [200, { not: 'a picture' }],
    say('A cat'),
  ];
  const agent = make({ reader: reading(), vision: true });
  const quiz = newQuiz();
  await agent.ask(quiz, 'Look at https://pics.example');
  const { messages } = requests.at(-1).body;
  const [read, seen, failed] = results(requests.at(-1));
  assert.equal(read.text, 'A [picture 1] here');
  assert.deepEqual(read.pictures, [{ picture: 1, about: 'A cat', url: photo }]);
  assert.ok(seen.ok);
  assert.match(failed.error, /could not be opened/);
  assert.equal(messages.at(-1).role, 'user');
  assert.equal(messages.at(-1).content[1].image_url.url, `data:image/jpeg;base64,${jpeg.toString('base64')}`);
  assert.equal(new URL(requests.find((r) => r.url.startsWith('/image')).url, baseUrl).searchParams.get('url'), photo);
  await agent.ask(quiz, 'And again?');
  assert.doesNotMatch(JSON.stringify(requests.at(-1).body), /base64/);

  script = [use(['read_page', { url: 'https://pics.example' }], ['view_picture', { url: photo }]), page(content)];
  await make({ reader: reading() }).ask(newQuiz(), 'Look at https://pics.example');
  const [blind, refused] = results(requests.at(-1));
  assert.equal(blind.pictures, undefined);
  assert.match(refused.error, /no such tool/);
});

test('reading pages has limits, and says when a page cannot be read', async () => {
  const urls = ['a', 'b', 'c'].map((name) => `https://${name}.example/`);
  script = [use(...urls.map((url) => ['read_page', { url }])), [403, { data: null, message: 'Blocked at 10.0.0.1' }], page('  ')];
  await make({ reader: reading({ dailyPages: 2 }) }).ask(newQuiz(), urls.join(' '));
  const [blocked, empty, over] = results(requests.at(-1));
  assert.equal(blocked.error, 'That page could not be read. Try another one.');
  assert.match(empty.error, /no text/);
  assert.match(over.error, /limit/);
});

test('reports failures without giving away the reason or the key, and carries on after', async () => {
  const quiz = newQuiz();
  const agent = make();
  script = [[401, { error: { message: 'Bad key sk-secret at 10.0.0.1' } }]];
  await agent.ask(quiz, 'Hello');
  assert.equal(lastTurn(agent, quiz).error, 'The AI service did not accept the server’s API key.');
  script = [[429, {}], [503, {}], say('Hi')]; // busy, so it waits
  await agent.ask(quiz, 'Again');
  assert.equal(lastTurn(agent, quiz).reply, 'Hi');
  assert.match(requests.at(-1).body.messages[2].content, /Stopped before finishing/);
});

test('stops at the daily limit', async () => {
  const quiz = newQuiz();
  const agent = make({ dailyTokens: 5000 });
  script = [[200, { choices: [{ message: say('Hi') }], usage: { prompt_tokens: 4000, completion_tokens: 900 } }]];
  await agent.ask(quiz, 'One');
  await agent.ask(quiz, 'Two');
  assert.match(lastTurn(agent, quiz).error, /limit/);
  assert.equal(requests.length, 1);
});

test('gives up on a model that never finishes', async () => {
  const quiz = newQuiz();
  const agent = make();
  script = Array.from({ length: 50 }, () => use(['get_quiz', {}]));
  await agent.ask(quiz, 'Loop');
  assert.match(lastTurn(agent, quiz).error, /carry on/);
  assert.equal(requests.length, 25);
});

test('keeps a long conversation within bounds', async () => {
  const quiz = newQuiz();
  const agent = make();
  for (let i = 0; i < 40; i += 1) await agent.ask(quiz, `${i} ${'x'.repeat(3900)}`);
  const { messages } = requests.at(-1).body;
  assert.ok(JSON.stringify(messages).length < 70_000);
  assert.equal(messages[1].role, 'user');
  assert.match(messages.at(-3).content, /^38 /);
});

test('one request at a time, which can be stopped', async () => {
  const quiz = newQuiz();
  const agent = make();
  let arrived;
  const waiting = new Promise((r) => { arrived = r; });
  script = [() => { arrived(); return new Promise(() => {}); }];
  const first = agent.ask(quiz, 'Slow');
  await waiting;
  await agent.ask(quiz, 'Ignored');
  assert.equal(agent.view(quiz).status, 'Thinking…');
  agent.stop(quiz);
  await first;
  assert.deepEqual(agent.view(quiz).turns.map((t) => [t.text, t.error]), [['Slow', 'Stopped.']]);
  assert.equal(agent.view(quiz).status, null);
});

test('in the app: only the quiz master can ask or see, and it survives a restart but not a deletion', async () => {
  const start = async () => {
    const app = createApp({ dataDir: dir, llm: { baseUrl: `${baseUrl}/v1`, apiKey: 'sk-secret', model: 'm' } });
    await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
    return [app, `127.0.0.1:${app.server.address().port}`];
  };
  const open = async (base, hello) => {
    const ws = new WebSocket(`ws://${base}/ws`);
    const seen = [];
    ws.on('message', (raw) => seen.push(JSON.parse(raw)));
    await new Promise((r) => ws.on('open', r));
    ws.send(JSON.stringify({ type: 'hello', ...hello }));
    const until = async (ok) => {
      for (let i = 0; i < 600; i += 1) {
        const found = seen.find(ok);
        if (found) return found;
        await new Promise((r) => setTimeout(r, 5));
      }
      throw new Error(`timed out: ${JSON.stringify(seen.at(-1))}`);
    };
    return { seen, until, ask: (text) => ws.send(JSON.stringify({ type: 'askAgent', text })) };
  };
  const post = async (base, url, body) => (await fetch(`http://${base}${url}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })).json();

  let [app, base] = await start();
  const { code, hostKey } = await post(base, '/api/quizzes', { title: 'Pub' });
  const tv = await open(base, { role: 'tv', code });
  await tv.until((m) => m.type === 'state');
  tv.ask('Let me in');
  const host = await open(base, { role: 'host', code, key: hostKey });
  assert.equal((await host.until((m) => m.type === 'state')).state.assistant, true);
  script = [use(['add_round', { name: 'One', questions: [{ question: 'Q', answer: 'Answer42' }] }]), say('It is Answer42')];
  host.ask('Write one');
  await host.until((m) => m.chat?.turns[0]?.reply);
  await host.until((m) => m.state?.rounds?.[0].questions.length === 1);
  assert.equal(requests.length, 2); // the TV was ignored
  assert.doesNotMatch(JSON.stringify(tv.seen), /Answer42|chat/);
  assert.doesNotMatch(JSON.stringify(host.seen), /sk-secret/);

  await app.close();
  [app, base] = await start();
  const back = await open(base, { role: 'host', code, key: hostKey });
  assert.equal((await back.until((m) => m.type === 'chat')).chat.turns[0].reply, 'It is Answer42');
  const file = path.join(dir, 'chats', `${code}.json`);
  assert.match(readFileSync(file, 'utf8'), /Write one/);
  await post(base, `/api/quizzes/${code}/delete`, { hostKey });
  assert.ok(!existsSync(file));
  assert.deepEqual(readdirSync(path.join(dir, 'chats')), []);
  await app.close();
});
