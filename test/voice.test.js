import assert from 'node:assert/strict';
import http from 'node:http';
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
  assert.deepEqual(requests[0].body, { text: '[dramatic, suspenseful] Why?', model_id: 'eleven_v4', voice_settings: { speed: 0.85 } });
  await voice.speak('Why?', { ...choice, delivery: 'plain' });
  assert.equal(requests[1].body.text, 'Why?');
});

test('stops at the daily limit', async () => {
  const voice = make({ dailyCharacters: 30 });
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

test('lists every page of voices', async () => {
  reply = (req) => [200, req.url.includes('next_page_token=p2')
    ? { voices: [{ voice_id: 'b', name: 'Bea' }], has_more: false }
    : { voices: [{ voice_id: 'a', name: 'Al', labels: { accent: 'british', age: 'middle_aged' } }], has_more: true, next_page_token: 'p2' }];
  assert.deepEqual(await make().voices(), [{ id: 'a', name: 'Al', about: 'british, middle aged' }, { id: 'b', name: 'Bea', about: '' }]);
});

test('only accepts sensible voice choices', () => {
  assert.equal(cleanChoice({ id: '../../v1/user' }), null);
  assert.equal(cleanChoice(null), null);
  assert.deepEqual(cleanChoice({ id: 'voice12345', delivery: 'constructor', pace: 9 }), { id: 'voice12345', delivery: 'plain', pace: 'normal' });
});
