import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { cleanChoice, createVoice } from '../voice.js';

let server;
let baseUrl;
let requests;
let reply;
before(async () => {
  server = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    requests.push({ url: req.url, key: req.headers['xi-api-key'], body: body && JSON.parse(body) });
    const [status, out] = reply(req);
    res.writeHead(status);
    res.end(typeof out === 'string' ? out : JSON.stringify(out));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); server.closeAllConnections(); });
beforeEach(() => { requests = []; reply = () => [200, 'mp3']; });
const make = (options) => createVoice({ apiKey: 'secret', baseUrl, ...options });
const choice = { id: 'voice12345', delivery: 'dramatic', pace: 'slow' };

test('sends the delivery and pace, and pays for repeated words once', async () => {
  const voice = make();
  const [a, b] = await Promise.all([voice.speak('Why?', choice), voice.speak('Why?', choice)]);
  assert.equal(a, b);
  assert.equal(String(voice.clip(a)), 'mp3');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].key, 'secret');
  assert.match(requests[0].url, /^\/v1\/text-to-speech\/voice12345\?/);
  assert.deepEqual(requests[0].body, { text: '[dramatic, suspenseful] [slowly] Why?', model_id: 'eleven_v4' });
  await voice.speak('Why?', { ...choice, delivery: 'plain', pace: 'normal' });
  assert.equal(requests[1].body.text, 'Why?');
});

test('stops at the daily limit', async () => {
  const voice = make({ dailyCharacters: 40 });
  await voice.speak('Why?', choice);
  await assert.rejects(voice.speak('Who?', choice), /limit/);
  assert.equal(requests.length, 1);
});

test('reports failures without hammering, and a replay tries again', async () => {
  const voice = make();
  reply = () => [401, { detail: { status: 'quota_exceeded', message: 'Out of credits' } }];
  await assert.rejects(voice.speak('Why?', choice), /Out of credits/);
  await assert.rejects(voice.speak('Why?', choice), /Out of credits/);
  assert.equal(requests.length, 1);
  reply = () => [200, 'mp3'];
  assert.ok(await voice.speak('Why?', choice, { retry: true }));
});

test('waits and tries again when ElevenLabs is busy, but not forever', async () => {
  const busy = [429, { detail: { message: 'Too many concurrent requests' } }];
  const voice = make({ busyWaitMs: 1, dailyCharacters: 40 }); // only enough for one
  reply = () => (requests.length < 3 ? busy : [200, 'mp3']);
  assert.equal(String(voice.clip(await voice.speak('Why?', choice))), 'mp3');
  assert.equal(requests.length, 3);
  requests = [];
  reply = () => busy;
  await assert.rejects(make({ busyWaitMs: 1 }).speak('Why?', choice), /Too many concurrent/);
  assert.equal(requests.length, 5);
});

test('a new take replaces the old one only once it is ready', async () => {
  const voice = make();
  const first = await voice.speak('Why?', choice);
  reply = () => [500, {}];
  await assert.rejects(voice.speak('Why?', choice, { fresh: true }), /500/);
  assert.equal(await voice.speak('Why?', choice), first);
  assert.equal(voice.status('Why?', choice).id, first);
  assert.match(voice.status('Why?', choice).error, /500/);
  reply = () => [200, 'new'];
  const making = voice.speak('Why?', choice, { fresh: true });
  assert.deepEqual(voice.status('Why?', choice), { id: first, making: true, error: undefined });
  const second = await making;
  assert.notEqual(second, first);
  assert.equal(String(voice.clip(second)), 'new');
  assert.equal(voice.clip(first), undefined);
  assert.deepEqual(voice.status('Why?', { ...choice, pace: 'fast' }), { id: undefined, making: false, error: undefined });
});

test('keeps clips on disk across a restart', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'clips-'));
  try {
    const old = make({ dir });
    await old.speak('Why?', choice);
    const id = await old.speak('Why?', choice, { fresh: true });
    writeFileSync(path.join(dir, 'half.mp3.tmp'), 'x');
    const voice = make({ dir });
    assert.deepEqual(readdirSync(dir), [`${id}.mp3`]);
    assert.equal(await voice.speak('Why?', choice), id);
    assert.equal(String(voice.clip(id)), 'mp3');
    assert.equal(requests.length, 2);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('lists every page of voices', async () => {
  reply = (req) => [200, req.url.includes('next_page_token=p2')
    ? { voices: [{ voice_id: 'b', name: 'Bea' }], has_more: false }
    : { voices: [{ voice_id: 'a', name: 'Al', labels: { accent: 'british', age: 'middle_aged' } }], has_more: true, next_page_token: 'p2' }];
  assert.deepEqual(await make().voices(), [{ id: 'a', name: 'Al', about: 'british, middle aged' }, { id: 'b', name: 'Bea', about: '' }]);
});

test('only accepts sensible voice choices', () => {
  assert.equal(cleanChoice({ id: '../../v1/user' }), null);
  assert.equal(cleanChoice(null), null);
  assert.deepEqual(cleanChoice({ id: 'random', from: ['voice12345', 'voice12345', '../x', 7] }).from, ['voice12345']);
  assert.equal('from' in cleanChoice({ id: 'random', from: [] }), false);
  assert.deepEqual(cleanChoice({ id: 'voice12345', delivery: 'constructor', pace: 9 }), { id: 'voice12345', delivery: 'plain', pace: 'normal' });
});
