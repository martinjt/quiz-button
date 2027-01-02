import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { WebSocket } from 'ws';
import { createApp } from '../server.js';

let app;
let origin;
let agent;
const start = async (options) => {
  const started = createApp(options);
  await new Promise((resolve) => started.server.listen(0, '127.0.0.1', resolve));
  return [started, `http://127.0.0.1:${started.server.address().port}`];
};
const connect = async (url) => {
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(url)));
  return client;
};
before(async () => {
  [app, origin] = await start({});
  agent = await connect(`${origin}/mcp`);
});
after(async () => { await agent.close(); await app.close(); });

const call = async (name, args = {}) => {
  const { content, isError } = await agent.callTool({ name, arguments: args });
  if (isError) throw new Error(content[0].text);
  return JSON.parse(content[0].text);
};
const make = (rounds) => call('create_quiz', { title: 'Pub', rounds });
const names = (quiz) => quiz.rounds.map((r) => r.name);
const texts = (round) => round.questions.map((q) => q.question);
const qs = (...list) => list.map((question) => ({ question, answer: `${question}!` }));

test('creates a quiz with rounds that the quiz master can open and watch change', async () => {
  const quiz = await call('create_quiz', {
    title: 'Christmas', theme: 'christmas',
    rounds: [{ name: 'Food', questions: qs('A', 'B') }, { questions: qs('C') }, { name: 'Read aloud' }],
  });
  assert.deepEqual(names(quiz), ['Food', 'Round 2', 'Read aloud']);
  assert.deepEqual(texts(quiz.rounds[0]), ['A', 'B']);
  const url = new URL(quiz.hostUrl);
  assert.equal(url.origin, origin);
  assert.equal(url.pathname, `/host/${quiz.code}`);

  const ws = new WebSocket(`${origin.replace('http', 'ws')}/ws`);
  const states = [];
  ws.on('message', (raw) => { const m = JSON.parse(raw); if (m.type === 'state') states.push(m.state); });
  const until = async (ok) => { while (!states.length || !ok(states.at(-1))) await new Promise((r) => setTimeout(r, 5)); };
  await new Promise((resolve) => ws.on('open', resolve));
  ws.send(JSON.stringify({ type: 'hello', role: 'host', code: quiz.code, key: url.hash.slice(1) }));
  await until((s) => s.title === 'Christmas' && s.theme === 'christmas' && s.rounds.length === 3);

  // An edit reaches the list at once, but not the question on screen.
  ws.send(JSON.stringify({ type: 'start' }));
  await until((s) => s.phase === 'open');
  await call('update_question', { code: quiz.code, token: quiz.token, questionId: quiz.rounds[0].questions[0].id, question: 'A2' });
  await until((s) => s.rounds[0].questions[0].text === 'A2');
  assert.equal(states.at(-1).question, 'A');
  assert.equal(states.at(-1).phase, 'open');
  await assert.rejects(call('remove_round', { code: quiz.code, token: quiz.token, roundId: quiz.rounds[0].id }), /being played/);
  ws.close();
});

test('edits rounds', async () => {
  const { code, token, rounds: [one, two] } = await make([{ name: 'One', questions: qs('A') }, { name: 'Two' }]);
  await call('add_round', { code, token, name: 'Zero', position: 1, questions: qs('Z') });
  await call('update_round', { code, token, roundId: one.id, name: 'Uno', position: 99 });
  let quiz = await call('get_quiz', { code: code.toLowerCase(), token });
  assert.deepEqual(names(quiz), ['Zero', 'Two', 'Uno']);
  assert.deepEqual(texts(quiz.rounds[2]), ['A']);
  await call('remove_round', { code, token, roundId: two.id });
  await call('update_quiz', { code, token, title: 'New', theme: 'halloween' });
  quiz = await call('get_quiz', { code, token });
  assert.deepEqual([names(quiz), quiz.title, quiz.theme], [['Zero', 'Uno'], 'New', 'halloween']);
});

test('the first round added to an empty quiz replaces its blank one', async () => {
  const { code, token } = await call('create_quiz', { title: 'Empty' });
  await call('add_round', { code, token, name: 'First' });
  await call('add_round', { code, token, name: 'Second' });
  assert.deepEqual(names(await call('get_quiz', { code, token })), ['First', 'Second']);
});

test('edits questions', async () => {
  const { code, token, rounds: [one, two] } = await make([{ name: 'One', questions: qs('A', 'B') }, { name: 'Two', questions: qs('C') }]);
  const [a, b] = one.questions;
  assert.deepEqual(texts((await call('add_questions', { code, token, roundId: one.id, questions: qs('X', 'Y'), position: 2 })).round), ['A', 'X', 'Y', 'B']);
  assert.deepEqual(texts((await call('update_question', { code, token, questionId: b.id, position: 1 })).round), ['B', 'A', 'X', 'Y']);
  const { round } = await call('update_question', { code, token, questionId: a.id, roundId: two.id, answer: '' });
  assert.deepEqual(round.questions.map((q) => [q.question, q.answer]), [['C', 'C!'], ['A', '']]);
  await assert.rejects(call('remove_questions', { code, token, questionIds: [a.id, 'nope'] }), /no question/);
  assert.equal((await call('get_quiz', { code, token })).questions, 5);
  assert.equal((await call('remove_questions', { code, token, questionIds: [a.id, b.id] })).questions, 3);
});

test('hints can be written, changed and removed', async () => {
  const { code, token, rounds: [{ id: roundId, questions: [a] }] } = await make([{ questions: [{ question: 'A', answer: 'a', hint: 'h' }] }]);
  assert.equal(a.hint, 'h');
  const added = await call('add_questions', { code, token, roundId, questions: [{ question: 'B', hint: 'b' }, { question: 'C' }] });
  assert.deepEqual(added.round.questions.map((q) => q.hint), ['h', 'b', '']);
  const edit = async (args) => (await call('update_question', { code, token, questionId: a.id, ...args })).round.questions[0];
  assert.equal((await edit({ hint: 'h2' })).hint, 'h2');
  assert.equal((await edit({ question: 'A2' })).hint, 'h2');
  const removed = await edit({ hint: '' });
  assert.deepEqual([removed.hint, removed.answer], ['', 'a']);
  await assert.rejects(edit({ hint: 'x'.repeat(201) }));
});

test('refuses what does not fit, and changes nothing', async () => {
  const many = (n) => qs(...Array.from({ length: n }, (_, i) => `Q${i}`));
  const { code, token, rounds: [round] } = await make([{ name: 'One', questions: many(150) }]);
  await assert.rejects(call('add_questions', { code, token, roundId: round.id, questions: many(51) }), /will not fit/);
  await assert.rejects(call('add_round', { code, token, name: 'Two', questions: many(51) }), /will not fit/);
  await assert.rejects(make([{ questions: many(150) }, { questions: many(51) }]), /will not fit/);
  await assert.rejects(make([{ questions: qs('x'.repeat(301)) }]));
  await assert.rejects(make([{ questions: qs(' \n ') }]));
  await assert.rejects(call('remove_round', { code, token, roundId: round.id }), /at least one round/);
  await assert.rejects(call('update_round', { code, token, roundId: 'nope', name: 'x' }), /no round/);
  await assert.rejects(call('update_quiz', { code, token, theme: 'nope' }));
  const after = await call('get_quiz', { code, token });
  assert.deepEqual([after.questions, names(after)], [150, ['One']]);
});

test('every tool but create_quiz needs the token for that quiz', async () => {
  const quiz = await make([{ name: 'One', questions: qs('A') }]);
  const other = await make([]);
  const { code, rounds: [round] } = quiz;
  const id = round.questions[0].id;
  const edits = {
    get_quiz: {}, update_quiz: { title: 'x' }, add_round: { name: 'x' }, update_round: { roundId: round.id, name: 'x' },
    remove_round: { roundId: round.id }, add_questions: { roundId: round.id, questions: qs('B') },
    update_question: { questionId: id, question: 'x' }, remove_questions: { questionIds: [id] },
  };
  const { tools } = await agent.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ['create_quiz', ...Object.keys(edits)].sort());
  for (const [name, args] of Object.entries(edits)) {
    await assert.rejects(call(name, { code, ...args }), /token/);
    for (const token of ['', other.token]) await assert.rejects(call(name, { code, token, ...args }), /code and token/);
  }
  await assert.rejects(call('get_quiz', { code: 'ZZZZ', token: quiz.token }), /code and token/);
  const { token, ...unchanged } = quiz;
  const { expiresAt, ...now } = await call('get_quiz', { code, token });
  delete unchanged.expiresAt;
  assert.deepEqual(now, unchanged);
});

test('a quiz made on the website can be edited with its key', async () => {
  const headers = { 'content-type': 'application/json' };
  const { code, hostKey } = await (await fetch(`${origin}/api/quizzes`, { method: 'POST', headers, body: '{}' })).json();
  await call('add_round', { code, token: hostKey, name: 'Space', questions: qs('A') });
  assert.deepEqual(names(await call('get_quiz', { code, token: hostKey })), ['Space']);
});

test('other sites cannot post here from a browser without a preflight', async () => {
  const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_quiz', arguments: { title: 'x' } } });
  const accept = 'application/json, text/event-stream';
  assert.equal((await fetch(`${origin}/mcp`, { method: 'POST', body, headers: { accept, 'content-type': 'text/plain' } })).status, 415);
  const preflight = await fetch(`${origin}/mcp`, { method: 'OPTIONS', headers: { origin: 'https://evil.example' } });
  assert.equal(preflight.headers.get('access-control-allow-origin'), null);
});

test('works under a path, and links to the public address', async () => {
  const [sub, url] = await start({ publicUrl: 'https://example.com/quiz' });
  const client = await connect(`${url}/quiz/mcp`);
  const { content } = await client.callTool({ name: 'create_quiz', arguments: { title: 'x' } });
  assert.match(JSON.parse(content[0].text).hostUrl, /^https:\/\/example\.com\/quiz\/host\/[A-Z]{4}#.{24}$/);
  await client.close();
  await sub.close();
});
