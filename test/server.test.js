import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { WebSocket } from 'ws';
import { AVATARS } from '../public/avatars.js';
import { BUZZERS } from '../public/buzzers.js';
import { createApp } from '../server.js';

let app;
let base;
const dataDir = mkdtempSync(path.join(tmpdir(), 'quiz-'));
const listen = async (options) => {
  app = createApp({ dataDir, ...options });
  await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
  base = `127.0.0.1:${app.server.address().port}`;
};
before(() => listen());
after(async () => { await app.close(); rmSync(dataDir, { recursive: true }); });

const post = (url, body) => fetch(`http://${base}${url}`, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

function client(hello, cookie) {
  const ws = new WebSocket(`ws://${base}/ws`, { headers: cookie ? { cookie } : {} });
  const seen = [];
  const waiting = [];
  ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', ...hello })));
  ws.on('message', (raw) => {
    seen.push(JSON.parse(raw));
    for (const check of [...waiting]) check();
  });
  return {
    send: (m) => ws.send(JSON.stringify(m)),
    close: () => ws.close(),
    // Resolves with the latest message once it satisfies the predicate.
    until: (ok) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timed out: ${JSON.stringify(seen.at(-1))}`)), 3000);
      const check = () => {
        const last = seen.findLast((m) => m.type !== 'beat' && m.type !== 'buzzed');
        if (!last || !ok(last.state ?? last)) return;
        clearTimeout(timer);
        waiting.splice(waiting.indexOf(check), 1);
        resolve(last.state ?? last);
      };
      waiting.push(check);
      check();
    }),
  };
}

async function join(code, name) {
  const res = await post(`/api/quizzes/${code}/join`, { name });
  assert.equal(res.status, 200);
  return res.headers.get('set-cookie').split(';')[0];
}

test('a whole question, end to end, surviving a restart', async () => {
  const { code, hostKey } = await (await post('/api/quizzes', { title: 'Pub' })).json();
  const annCookie = await join(code, 'Ann');
  let host = client({ role: 'host', code, key: hostKey });
  const tv = client({ role: 'tv', code });
  const ann = client({ role: 'player', code }, annCookie);
  const bob = client({ role: 'player', code }, await join(code, 'Bob'));
  await host.until((s) => s.players?.filter((p) => p.connected).length === 2);

  // Two noises neither of them was given.
  const { me, taken } = await ann.until((s) => Object.keys(s.taken ?? {}).length);
  const [first, second] = BUZZERS.map((b) => b.id).filter((id) => id !== me.buzzer && !(id in taken));
  ann.send({ type: 'buzzer', id: first });
  await bob.until((s) => s.taken[first] === 'Ann');
  bob.send({ type: 'buzzer', id: first }); // too late
  bob.send({ type: 'buzzer', id: second });
  assert.equal((await ann.until((s) => s.taken[second] === 'Bob')).me.buzzer, first);

  host.send({ type: 'start' });
  const { turn } = await ann.until((s) => s.phase === 'open');
  ann.send({ type: 'correct' }); // players cannot use host controls
  ann.send({ type: 'buzz', turn });
  assert.equal((await tv.until((s) => s.phase === 'locked')).winner.buzzer, first);
  assert.equal((await bob.until((s) => s.phase === 'locked')).me.won, false);
  bob.send({ type: 'buzz', turn });
  assert.equal((await bob.until((s) => s.buzz)).buzz.place, 2);
  assert.deepEqual((await tv.until((s) => s.leaderboard?.length === 2)).leaderboard.map((b) => b.name), ['Ann', 'Bob']);
  host.send({ type: 'correct' });
  await ann.until((s) => s.phase === 'result' && s.me.score === 1);

  await app.close();
  await listen();
  const back = client({ role: 'player', code }, annCookie);
  assert.equal((await back.until((s) => s.me)).me.score, 1);
  host = client({ role: 'host', code, key: hostKey });
  await host.until((s) => s.phase === 'result');
  host.close(); back.close();
});

test('photos: only for players, only JPEGs, kept over a restart, gone with the player', async () => {
  const { code, hostKey } = await (await post('/api/quizzes', {})).json();
  const cookie = await join(code, 'Ann');
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(500, 7)]);
  const send = async (body, headers) => (await fetch(`http://${base}/api/quizzes/${code}/photo`, {
    method: 'POST', body, headers: { 'content-type': 'image/jpeg', cookie, ...headers },
  })).status;
  const get = (id) => fetch(`http://${base}/photos/${id}.jpg`);
  assert.equal(await send(jpeg, { cookie: '' }), 403);
  assert.equal(await send(jpeg, { 'content-type': 'text/plain' }), 415);
  assert.equal(await send(Buffer.from('<svg onload=x>')), 415);
  assert.equal(await send(Buffer.concat([jpeg, Buffer.alloc(200_000)])), 413);
  assert.equal(await send(jpeg), 200);

  let host = client({ role: 'host', code, key: hostKey });
  const first = (await host.until((s) => s.players?.[0]?.photo)).players[0].photo;
  assert.deepEqual(Buffer.from(await (await get(first)).arrayBuffer()), jpeg);
  assert.equal(await send(jpeg), 200); // a retake replaces the old one
  const second = (await host.until((s) => s.players[0].photo !== first)).players[0].photo;
  assert.equal((await get(first)).status, 404);

  await app.close();
  await listen();
  assert.equal((await get(second)).status, 200);
  host = client({ role: 'host', code, key: hostKey });
  const { players } = await host.until((s) => s.players);
  host.send({ type: 'removePlayer', id: players[0].id });
  await host.until((s) => s.players.length === 0);
  assert.equal((await get(second)).status, 404);
  host.close();
});

test('avatars: only for players, only from the list, and they swap with photos', async () => {
  const { code, hostKey } = await (await post('/api/quizzes', {})).json();
  const cookie = await join(code, 'Ann');
  const pick = async (avatar, headers = { cookie }) => (await fetch(`http://${base}/api/quizzes/${code}/avatar`, {
    method: 'POST', body: JSON.stringify({ avatar }), headers: { 'content-type': 'application/json', ...headers },
  })).status;
  assert.equal(await pick('fox', {}), 403);
  for (const bad of ['../app.css', 'FOX', '', null, ['fox']]) assert.equal(await pick(bad), 400);
  assert.equal(await pick('fox'), 200);

  const host = client({ role: 'host', code, key: hostKey });
  await host.until((s) => s.players?.[0]?.avatar === 'fox');
  await fetch(`http://${base}/api/quizzes/${code}/photo`, {
    method: 'POST', headers: { 'content-type': 'image/jpeg', cookie }, body: Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  });
  const { photo } = (await host.until((s) => s.players[0].photo && !s.players[0].avatar)).players[0];
  assert.equal(await pick('owl'), 200);
  await host.until((s) => s.players[0].avatar === 'owl' && !s.players[0].photo);
  assert.equal((await fetch(`http://${base}/photos/${photo}.jpg`)).status, 404); // the photo is deleted

  await app.close();
  await listen();
  const ann = client({ role: 'player', code }, cookie);
  assert.equal((await ann.until((s) => s.me)).me.avatar, 'owl');
  ann.close();
  for (const name of AVATARS) {
    const res = await fetch(`http://${base}/avatars/${name}.svg`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/svg+xml');
  }
});

test('a full question list loads in one go and runs in order', async () => {
  const { code, hostKey } = await (await post('/api/quizzes', {})).json();
  const host = client({ role: 'host', code, key: hostKey });
  await host.until((s) => s.players);
  const questions = Array.from({ length: 210 }, (_, i) => ({ text: `${i} ${'é'.repeat(290)}`, answer: 'a'.repeat(200) }));
  host.send({ type: 'addQuestions', questions: [null, { text: 5 }, ...questions] });
  const s = await host.until((v) => v.rounds?.[0].questions.length);
  assert.equal(s.rounds[0].questions.length, 198); // the first 200 entries, less the two bad ones
  host.send({ type: 'start' });
  assert.match((await host.until((v) => v.phase === 'open')).question, /^0 /);
  host.send({ type: 'close' });
  host.send({ type: 'clearQuestions' });
  await host.until((v) => v.rounds[0].questions.length === 0);
  host.close();
});

test('the quiz master picks the TV theme, and it survives a restart', async () => {
  const { code, hostKey } = await (await post('/api/quizzes', {})).json();
  const host = client({ role: 'host', code, key: hostKey });
  let tv = client({ role: 'tv', code });
  assert.equal((await tv.until((s) => s.phase)).theme, 'classic');
  host.send({ type: 'theme', theme: 'christmas' });
  await tv.until((s) => s.theme === 'christmas');
  const phone = client({ role: 'player', code }, await join(code, 'Ada'));
  assert.equal((await phone.until((s) => s.me)).theme, 'christmas'); // for its celebrations
  phone.close();
  for (const theme of ['nope', 'toString', ['halloween'], null]) host.send({ type: 'theme', theme });
  host.send({ type: 'addQuestion', text: 'sent after the bad themes' });
  assert.equal((await host.until((s) => s.rounds?.[0].questions?.length)).theme, 'christmas');

  await app.close();
  await listen();
  tv = client({ role: 'tv', code });
  assert.equal((await tv.until((s) => s.phase)).theme, 'christmas');
  tv.close();
});

test('the host link is needed to run the quiz', async () => {
  const { code } = await (await post('/api/quizzes', {})).json();
  for (const key of [undefined, '', 'x'.repeat(24), 'é'.repeat(24)]) {
    const c = client({ role: 'host', code, key });
    await c.until((m) => m.type === 'gone');
    c.close();
  }
});

test('deleting a quiz tells everyone connected, and anyone who reconnects', async () => {
  const { code, hostKey } = await (await post('/api/quizzes', { title: 'Pub' })).json();
  const other = await (await post('/api/quizzes', {})).json();
  const cookie = await join(code, 'Ann');
  await fetch(`http://${base}/api/quizzes/${code}/photo`, {
    method: 'POST', headers: { 'content-type': 'image/jpeg', cookie }, body: Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  });
  const clients = [
    client({ role: 'host', code, key: hostKey }), client({ role: 'tv', code }), client({ role: 'player', code }, cookie),
  ];
  const { players } = await clients[0].until((s) => s.players?.[0]?.connected && s.players[0].photo);
  await clients[1].until((s) => s.phase);
  const running = async () => (await (await post('/api/quizzes/running', {
    quizzes: [{ code, hostKey }, other, { code, hostKey: 'wrong' }, { code: 'ZZZZ', hostKey: '' }, { code: 'ZZZZ' }, null],
  })).json()).running;
  assert.deepEqual(await running(), [code, other.code]);

  const remove = async (key) => (await post(`/api/quizzes/${code}/delete`, { hostKey: key })).status;
  for (const bad of [undefined, 'wrong', other.hostKey]) assert.equal(await remove(bad), 403);
  assert.equal(await remove(hostKey), 200);
  for (const c of clients) assert.equal((await c.until((m) => m.type === 'gone')).ended, true);
  assert.equal((await fetch(`http://${base}/photos/${players[0].photo}.jpg`)).status, 404);
  assert.equal((await post(`/api/quizzes/${code}/join`, { name: 'Bob' })).status, 404);
  assert.equal(await remove(hostKey), 200); // deleting twice is fine
  assert.deepEqual(await running(), [other.code]);

  await app.close();
  await listen();
  for (const hello of [{ role: 'host', key: hostKey }, { role: 'tv' }, { role: 'player' }]) {
    const back = client({ code, ...hello }, cookie);
    assert.equal((await back.until((m) => m.type === 'gone')).ended, true);
    back.close();
  }
  assert.deepEqual(await running(), [other.code]);
  for (const c of clients) c.close();
});

test('a visitor without a cookie is asked to join', async () => {
  const { code } = await (await post('/api/quizzes', {})).json();
  const c = client({ role: 'player', code: code.toLowerCase() });
  assert.equal((await c.until((s) => s.phase)).me, null);
  c.close();
});

test('pages, bad input and unknown quizzes', async () => {
  const status = async (url, options) => (await fetch(`http://${base}${url}`, options)).status;
  for (const url of ['/', '/BCDF', '/tv/BCDF', '/host/BCDF', '/font.woff2', '/qrcode.js', '/healthz', '/themes.js', '/decor.js']) assert.equal(await status(url), 200);
  assert.equal(await status('/server.js'), 404);
  assert.equal(await status('/api/quizzes', { method: 'POST', body: '{}' }), 415);
  assert.equal((await post('/api/quizzes', null)).status, 400);
  assert.equal((await post('/api/quizzes/ZZZZ/join', { name: 'x' })).status, 404);
});

test('the quiz master makes, remakes and hears audio for every question', async () => {
  let broken = false;
  const spoken = [];
  const eleven = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    spoken.push(JSON.parse(body).text);
    res.writeHead(broken ? 500 : 200).end(broken ? '{}' : `take ${spoken.length}`);
  });
  await new Promise((resolve) => eleven.listen(0, '127.0.0.1', resolve));
  await app.close();
  await listen({ elevenLabs: { apiKey: 'secret', baseUrl: `http://127.0.0.1:${eleven.address().port}` } });
  try {
    const { code, hostKey } = await (await post('/api/quizzes', {})).json();
    const host = client({ role: 'host', code, key: hostKey });
    const list = ['One?', 'Two?', 'Three?', 'Four?', 'Five?'];
    await host.until((m) => m.rounds);
    host.send({ type: 'makeAllAudio' }); // no voice yet, so nothing happens
    host.send({ type: 'addQuestions', questions: list.map((text) => ({ text })) });
    assert.equal((await host.until((s) => s.rounds?.[0].questions.length === 5)).voice.audio, null);
    host.send({ type: 'voice', choice: { id: 'voice12345' } });
    const settled = (ok) => host.until((m) => {
      const audio = m.audio ?? m.voice?.audio;
      const clips = Object.values(audio?.clips ?? {});
      return clips.length === 5 && !audio.job && clips.every((c) => !c.making) && ok(clips);
    }).then((m) => Object.values((m.audio ?? m.voice.audio).clips));

    host.send({ type: 'makeAllAudio' });
    const first = await settled((clips) => clips.every((c) => c.id));
    assert.deepEqual([...spoken].sort(), [...list].sort()); // each one paid for once
    assert.match(await (await fetch(`http://${base}/audio/${first[0].id}.mp3`)).text(), /^take/);

    host.send({ type: 'makeAllAudio', fresh: true });
    const second = await settled((clips) => clips.every((c, i) => c.id && c.id !== first[i].id));
    assert.equal(spoken.length, 10);
    assert.equal((await fetch(`http://${base}/audio/${first[0].id}.mp3`)).status, 404);

    broken = true;
    host.send({ type: 'makeAllAudio', fresh: true });
    const third = await settled((clips) => clips.some((c) => c.error));
    assert.deepEqual(third.map((c) => c.id), second.map((c) => c.id)); // nothing lost
    assert.ok(spoken.length <= 14, 'gave up early');
    host.close();
  } finally {
    eleven.close();
    eleven.closeAllConnections();
  }
});

test('audio covers every round, and introductions are ready before they are needed', async () => {
  const spoken = [];
  const eleven = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    spoken.push(JSON.parse(body).text);
    res.end('mp3');
  });
  await new Promise((resolve) => eleven.listen(0, '127.0.0.1', resolve));
  await app.close();
  await listen({ elevenLabs: { apiKey: 'secret', baseUrl: `http://127.0.0.1:${eleven.address().port}` } });
  try {
    const { code, hostKey } = await (await post('/api/quizzes', {})).json();
    const cookie = await join(code, 'Ann');
    const host = client({ role: 'host', code, key: hostKey });
    const tv = client({ role: 'tv', code });
    const ann = client({ role: 'player', code }, cookie);
    await host.until((s) => s.players?.[0]?.connected);
    host.send({ type: 'addQuestions', questions: [{ text: 'S1?', round: 'Space' }, { text: 'S2?', round: 'Space' }, { text: 'A1?', round: 'Art' }] });
    host.send({ type: 'voice', choice: { id: 'voice12345' } });
    host.send({ type: 'makeAllAudio' });
    await host.until((m) => {
      const clips = Object.values((m.audio ?? m.voice?.audio)?.clips ?? {});
      return clips.length === 3 && clips.every((c) => c.id && !c.making);
    });
    assert.deepEqual([...spoken].sort(), ['A1?', 'Round 1. Space.', 'S1?', 'S2?']);
    host.send({ type: 'startRound' });
    await tv.until((m) => m.type === 'say');
    assert.equal(spoken.length, 4); // the introduction was already there
    for (const client of [host, tv, ann]) client.close();
  } finally {
    eleven.close();
    eleven.closeAllConnections();
  }
});

test('buzzers open once every TV has read the question out, or cannot', async () => {
  let works = true;
  const eleven = http.createServer((req, res) => { res.writeHead(works ? 200 : 500).end(works ? 'mp3' : '{}'); });
  await new Promise((resolve) => eleven.listen(0, '127.0.0.1', resolve));
  await app.close();
  await listen({ elevenLabs: { apiKey: 'secret', baseUrl: `http://127.0.0.1:${eleven.address().port}` } });
  try {
    const { code, hostKey } = await (await post('/api/quizzes', {})).json();
    const ann = client({ role: 'player', code }, await join(code, 'Ann'));
    const host = client({ role: 'host', code, key: hostKey });
    const tv = client({ role: 'tv', code, soundOn: true });
    const tv2 = client({ role: 'tv', code, soundOn: true });
    await host.until((s) => s.players?.[0]?.connected && s.voice.tv === 'ready');
    host.send({ type: 'addQuestions', questions: ['Q1?', 'Q2?', 'Q3?', 'Q4?', 'Q5?'].map((text) => ({ text })) });
    host.send({ type: 'voice', choice: { id: 'voice12345' } });
    await tv2.until((s) => s.voice === true);
    const next = async () => {
      host.send({ type: 'close' });
      await ann.until((s) => s.phase === 'result');
      host.send({ type: 'start' });
    };

    host.send({ type: 'start' });
    const { id } = await tv.until((m) => m.type === 'say');
    await tv2.until((m) => m.type === 'say');
    const { turn } = await ann.until((s) => s.phase === 'reading' && s.question === 'Q1?' && !s.canBuzz);
    ann.send({ type: 'buzz', turn }); // too early
    tv.send({ type: 'said', id: 'something else' });
    tv.send({ type: 'said', id });
    await new Promise((resolve) => setTimeout(resolve, 100));
    await ann.until((s) => s.phase === 'reading'); // the other TV is still going
    tv2.send({ type: 'said', id });
    await ann.until((s) => s.phase === 'open' && s.canBuzz);

    await next(); // the quiz master skips the rest
    await ann.until((s) => s.phase === 'reading');
    host.send({ type: 'openBuzzers' });
    await ann.until((s) => s.phase === 'open');

    await next(); // one TV goes, and the other loses its sound
    await tv.until((m) => m.type === 'say');
    await tv2.until((m) => m.type === 'say');
    tv2.close();
    tv.send({ type: 'sound', on: false });
    await ann.until((s) => s.phase === 'open');

    await next(); // nobody could hear it
    await ann.until((s) => s.question === 'Q4?' && s.phase === 'open');

    works = false; // Q5 is already made, so ask one that is not
    tv.send({ type: 'sound', on: true });
    host.send({ type: 'addQuestion', text: 'Q6?' });
    const { rounds } = await host.until((s) => s.rounds?.[0].questions.length === 6 && s.voice.tv === 'ready');
    host.send({ type: 'close' });
    await ann.until((s) => s.phase === 'result');
    host.send({ type: 'start', id: rounds[0].questions[5].id });
    await ann.until((s) => s.question === 'Q6?' && s.phase === 'open');
    for (const c of [host, tv, ann]) c.close();
  } finally {
    eleven.close();
    eleven.closeAllConnections();
  }
});

test('random gives each question its own voice, and keeps it', async () => {
  const spoken = []; // [voice, text]
  let listed = false;
  const eleven = http.createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    if (req.url.startsWith('/v2/voices')) {
      const voices = ['voiceAAAA', 'voiceBBBB', 'voiceCCCC'].map((id) => ({ voice_id: id, name: id }));
      return void res.writeHead(listed ? 200 : 500).end(JSON.stringify(listed ? { voices } : {}));
    }
    spoken.push([/text-to-speech\/(\w+)/.exec(req.url)[1], JSON.parse(body).text]);
    return void res.end('mp3');
  });
  await new Promise((resolve) => eleven.listen(0, '127.0.0.1', resolve));
  await app.close();
  const options = { elevenLabs: { apiKey: 'secret', baseUrl: `http://127.0.0.1:${eleven.address().port}` } };
  await listen(options);
  try {
    const { code, hostKey } = await (await post('/api/quizzes', {})).json();
    let host = client({ role: 'host', code, key: hostKey });
    await host.until((s) => s.rounds);
    host.send({ type: 'addQuestions', questions: ['1?', '2?', '3?', '4?'].map((text) => ({ text })) });
    host.send({ type: 'voice', choice: { id: 'random' } });
    assert.equal((await host.until((s) => s.voice?.error)).voice.choice, null); // no voices to pick from

    listed = true;
    host.send({ type: 'voice', choice: { id: 'random' } });
    const chosen = await host.until((s) => s.voice?.choice);
    assert.deepEqual(chosen.voice.choice, { id: 'random', delivery: 'plain', pace: 'normal' });
    host.send({ type: 'makeAllAudio' });
    const allMade = (m) => {
      const clips = Object.values((m.audio ?? m.voice?.audio)?.clips ?? {});
      return clips.length === 4 && clips.every((c) => c.id && !c.making);
    };
    await host.until(allMade);
    const voices = Object.fromEntries(spoken.map(([id, text]) => [text, id]));
    assert.equal(new Set([voices['1?'], voices['2?'], voices['3?']]).size, 3);
    assert.notEqual(voices['4?'], voices['3?']); // never twice running
    assert.equal(spoken.length, 4);

    // Turning it off and on again, or restarting, deals the same voices.
    host.send({ type: 'voice', choice: null });
    await host.until((s) => s.voice && !s.voice.choice);
    host.send({ type: 'voice', choice: { id: 'random' } });
    await host.until(allMade);
    host.close();
    await app.close();
    await listen(options);
    host = client({ role: 'host', code, key: hostKey });
    await host.until(allMade);
    assert.equal(spoken.length, 4);

    // Narrowing the list only replaces voices that are no longer allowed.
    const from = [voices['1?'], voices['2?']];
    host.send({ type: 'voice', choice: { id: 'random', from: [...from, 'voiceGONE', '../x'] } });
    await host.until((s) => s.voice?.choice?.from);
    host.send({ type: 'makeAllAudio' });
    await host.until(allMade);
    const remade = spoken.slice(4);
    assert.ok(remade.some(([, text]) => text === '3?'));
    assert.ok(remade.every(([id, text]) => from.includes(id) && !from.includes(voices[text])));
    host.close();
  } finally {
    eleven.close();
    eleven.closeAllConnections();
  }
});

test('every page shows the version', async () => {
  const tagged = createApp({ version: 'v1.2.3' });
  await new Promise((resolve) => tagged.server.listen(0, '127.0.0.1', resolve));
  const page = async (origin, url) => (await fetch(`http://${origin}${url}`)).text();
  try {
    for (const url of ['/', '/BCDF', '/tv/BCDF', '/host/BCDF']) {
      assert.match(await page(`127.0.0.1:${tagged.server.address().port}`, url), /<p class="version">v1\.2\.3<\/p>/);
      assert.match(await page(base, url), /<p class="version">dev<\/p>/);
    }
  } finally {
    await tagged.close();
  }
});

test('runs under a path when the public URL has one', async () => {
  const sub = createApp({ publicUrl: 'https://example.com/quiz' });
  await new Promise((resolve) => sub.server.listen(0, '127.0.0.1', resolve));
  const origin = `127.0.0.1:${sub.server.address().port}`;
  const get = (url) => fetch(`http://${origin}${url}`, { redirect: 'manual' });
  try {
    assert.equal((await get('/quiz')).headers.get('location'), '/quiz/');
    for (const url of ['/quiz/', '/quiz/BCDF', '/quiz/app.css', '/healthz']) assert.equal((await get(url)).status, 200);
    assert.equal((await get('/quizzes/')).status, 404);
    // Everything a page links to must resolve inside the path.
    for (const page of ['/quiz/', '/quiz/BCDF', '/quiz/host/BCDF', '/quiz/tv/BCDF']) {
      const html = await (await get(page)).text();
      for (const [, link] of html.matchAll(/(?:href|src)="([^"]+)"/g)) {
        const { pathname } = new URL(link, `http://${origin}${page}`);
        assert.match(pathname, /^\/quiz\//);
        assert.equal((await get(pathname)).status, 200, `${page} links to ${link}`);
      }
    }
    const headers = { 'content-type': 'application/json' };
    const { code } = await (await fetch(`http://${origin}/quiz/api/quizzes`, { method: 'POST', headers, body: '{}' })).json();
    const joined = await fetch(`http://${origin}/quiz/api/quizzes/${code}/join`, { method: 'POST', headers, body: '{"name":"Ann"}' });
    assert.match(joined.headers.get('set-cookie'), /Path=\/quiz\/;/);
    const ws = new WebSocket(`ws://${origin}/quiz/ws`);
    await new Promise((resolve, reject) => { ws.on('open', resolve); ws.on('error', reject); });
    ws.close();
  } finally {
    await sub.close();
  }
});

test('every buzzer has a recording', async () => {
  for (const { id } of BUZZERS) {
    const res = await fetch(`http://${base}/buzzers/${id}.mp3`);
    assert.equal(res.headers.get('content-type'), 'audio/mpeg', id);
    assert.ok((await res.arrayBuffer()).byteLength > 2000, id);
  }
});
