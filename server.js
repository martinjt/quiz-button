import http from 'node:http';
import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { SpanStatusCode, trace } from '@opentelemetry/api';
import { WebSocketServer } from 'ws';
import { createAgent } from './agent.js';
import { AVATARS } from './public/avatars.js';
import { BUZZERS } from './public/buzzers.js';
import { createMcp } from './mcp.js';
import { Quiz, cleanText } from './quiz.js';
import { createReader } from './reader.js';
import { createSearch } from './search.js';
import { DELIVERIES, PACES, RANDOM, cleanChoice, createVoice } from './voice.js';

const MAX_QUIZZES = 2000;
const QUIZ_TTL_MS = 48 * 60 * 60 * 1000;
// Phones shrink photos to about 20 KB before sending, so this is generous.
const MAX_PHOTO_BYTES = 100_000;
const MAX_PHOTOS = 2000;
const SAMPLE = 'Fingers on buzzers! Here comes your next question.';
// ElevenLabs' smaller plans only allow a few requests at once.
const AUDIO_WORKERS = 2;
const AUDIO_MAX_FAILURES = 3;
// A TV says when it has finished reading. If it never does, the buzzers open this
// long after the clip should have ended.
const READING_GRACE_MS = 5000;
const CLIP_BYTES_PER_MS = 16; // clips are 128 kbps
const HEARTBEAT_MS = 4000;
const COOKIE = 'quiz_player';
// No vowels, so codes never spell anything (and never collide with a page name).
const CODE_LETTERS = 'BCDFGHJKLMNPQRSTVWXZ';

const root = path.dirname(fileURLToPath(import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg',
};

// Every file we serve is read once at startup, so there are no paths to traverse.
function loadAssets(version) {
  const read = (file) => {
    const type = TYPES[path.extname(file)];
    if (!type) throw new Error(`No content type for ${file}`);
    return { body: readFileSync(file), type };
  };
  const assets = new Map();
  for (const name of ['app.css', 'avatars.js', 'buzzers.js', 'common.js', 'home.js', 'host.js', 'play.js', 'questions.js', 'themes.js', 'decor.js', 'celebrate.js', 'tv.js', 'favicon.svg',
    'home.html', 'host.html', 'play.html', 'tv.html', ...AVATARS.map((name) => `avatars/${name}.svg`),
    ...BUZZERS.map(({ id }) => `buzzers/${id}.mp3`)]) {
    assets.set(`/${name}`, read(path.join(root, 'public', name)));
  }
  for (const [name, asset] of assets) {
    if (name.endsWith('.html')) asset.body = Buffer.from(asset.body.toString().replace('%VERSION%', () => version));
  }
  const packageDir = (name) => path.join(root, 'node_modules', name);
  assets.set('/font.woff2', read(path.join(packageDir('@fontsource-variable/bricolage-grotesque'),
    'files/bricolage-grotesque-latin-wght-normal.woff2')));
  assets.set('/qrcode.js', read(path.join(packageDir('qrcode-generator'), 'dist/qrcode.mjs')));
  return assets;
}

const tracer = trace.getTracer('quiz'); // does nothing unless telemetry.js is loaded

const now = () => performance.now();
const sameKey = (a, b) =>
  typeof a === 'string' && a.length === b.length && Buffer.byteLength(a) === Buffer.byteLength(b) &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b));

function readCookie(req) {
  const match = /(?:^|;\s*)quiz_player=([\w-]{32})(?:;|$)/.exec(req.headers.cookie ?? '');
  return match?.[1];
}

async function readJson(req) {
  const data = JSON.parse(await readBytes(req, 10_000));
  if (!data || typeof data !== 'object') throw new Error('not an object');
  return data;
}

// Reads a body into memory, giving up as soon as it is over the limit.
async function readBytes(req, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new Error('too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

export function createApp({ dataDir, publicUrl = '', elevenLabs, llm, search, reader, version = 'dev' } = {}) {
  const voice = elevenLabs?.apiKey ? createVoice({ ...elevenLabs, dir: dataDir && path.join(dataDir, 'audio') }) : undefined;
  const voiceErrors = new WeakMap(); // quiz -> the last thing that went wrong
  const audioJobs = new Map(); // quiz -> { done, total, failed, stopping } while making a batch
  const assets = loadAssets(version);
  // PUBLIC_URL may include a path, such as https://example.com/quiz. Requests are
  // accepted with or without it, so local health checks need not know about it.
  const basePath = publicUrl ? new URL(publicUrl).pathname.replace(/\/+$/, '') : '';
  const localPath = (url) => {
    const pathname = url.split('?')[0];
    return basePath && pathname.startsWith(`${basePath}/`) ? pathname.slice(basePath.length) : pathname;
  };
  const quizzes = new Map();
  const sockets = new Map(); // code -> Set of sockets
  const file = dataDir && path.join(dataDir, 'quizzes.json');

  // ---- persistence: a snapshot on disk so a restart does not end the quiz ----

  if (file) {
    mkdirSync(dataDir, { recursive: true });
    try {
      for (const data of JSON.parse(readFileSync(file, 'utf8'))) quizzes.set(data.code, Quiz.from(data, now()));
    } catch (error) {
      if (error.code !== 'ENOENT') console.error(`Could not read ${file}, starting empty:`, error.message);
    }
  }

  // Photos are their own files, so the snapshot stays small. A new photo gets a
  // new id, which means a photo URL never changes content.
  const photos = new Map(); // id -> JPEG bytes
  const photoDir = dataDir && path.join(dataDir, 'photos');
  const photoFile = (id) => path.join(photoDir, `${id}.jpg`);
  if (photoDir) {
    mkdirSync(photoDir, { recursive: true });
    const players = [...quizzes.values()].flatMap((quiz) => quiz.players);
    const wanted = new Set(players.map((p) => p.photo).filter(Boolean));
    for (const name of readdirSync(photoDir)) {
      const id = path.basename(name, '.jpg');
      if (wanted.has(id)) photos.set(id, readFileSync(photoFile(id)));
      else rmSync(path.join(photoDir, name), { force: true });
    }
    for (const p of players) if (!photos.has(p.photo)) p.photo = null;
  }
  function addPhoto(bytes) {
    const id = randomBytes(12).toString('base64url');
    if (photoDir) writeFileSync(photoFile(id), bytes);
    photos.set(id, bytes);
    return id;
  }
  function dropPhoto(id) {
    if (!photos.delete(id) || !photoDir) return;
    try {
      rmSync(photoFile(id), { force: true });
    } catch (error) {
      console.error('Could not delete a photo:', error.message);
    }
  }

  let saveTimer;
  function save() {
    clearTimeout(saveTimer);
    saveTimer = undefined;
    if (!file) return;
    try {
      writeFileSync(`${file}.tmp`, JSON.stringify([...quizzes.values()]));
      renameSync(`${file}.tmp`, file);
    } catch (error) {
      console.error('Could not save quizzes:', error.message);
    }
  }
  const saveSoon = () => { saveTimer ??= setTimeout(save, 1000); };

  // ---- broadcasting ----

  const room = (code) => sockets.get(code) ?? new Set();
  const connectionsOf = (quiz, id) => [...room(quiz.code)].filter((s) => s.role === 'player' && s.playerId === id);

  function send(ws, message) {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(message));
  }

  function broadcast(quiz) {
    const connected = new Set([...room(quiz.code)].map((s) => s.playerId).filter(Boolean));
    const isConnected = (id) => connected.has(id);
    const shared = {};
    for (const ws of room(quiz.code)) {
      const view = ws.role === 'player'
        ? quiz.view('player', { playerId: ws.playerId, isConnected })
        : (shared[ws.role] ??= { ...quiz.view(ws.role, { isConnected }), voice: voiceView(quiz, ws.role), ...(ws.role === 'host' && { assistant: Boolean(agent) }) });
      send(ws, { type: 'state', state: view });
    }
  }

  // Progress on audio only matters to the quiz master, and comes in bursts.
  const audioTimers = new Map();
  function audioChanged(quiz) {
    if (audioTimers.has(quiz)) return;
    audioTimers.set(quiz, setTimeout(() => {
      audioTimers.delete(quiz);
      for (const ws of room(quiz.code)) if (ws.role === 'host') send(ws, { type: 'audio', audio: audioView(quiz) });
    }, 150));
  }

  function audioView(quiz) {
    if (!voice || !quiz.voice) return null;
    const { done, total, stopping } = audioJobs.get(quiz) ?? {};
    return {
      error: voiceErrors.get(quiz) ?? '',
      job: total ? { done, total, stopping } : null,
      clips: Object.fromEntries(quiz.allQuestions.map((q) => [q.id, voice.status(q.text, choiceFor(quiz, q.text))])),
    };
  }

  const tvsOf = (quiz) => [...room(quiz.code)].filter((s) => s.role === 'tv');

  function voiceView(quiz, role) {
    if (role === 'tv') return Boolean(voice && quiz.voice);
    const tvs = tvsOf(quiz);
    return {
      available: Boolean(voice),
      choice: quiz.voice,
      audio: audioView(quiz),
      error: voiceErrors.get(quiz) ?? '',
      tv: !tvs.length ? 'none' : tvs.some((s) => s.soundOn) ? 'ready' : 'blocked',
    };
  }

  function changed(quiz) {
    quiz.updatedAt = Date.now();
    saveSoon();
    broadcast(quiz);
  }

  // ---- reading questions out ----

  // The voice for some words: the chosen one, or their own if every question differs.
  function choiceFor(quiz, text) {
    return quiz.voice.id === RANDOM ? { ...quiz.voice, id: quiz.voiceFor(text) } : quiz.voice;
  }

  const choosing = new WeakMap(); // quiz -> the latest choice asked for
  async function chooseVoice(quiz, wanted) {
    const choice = cleanChoice(wanted);
    choosing.set(quiz, choice);
    let problem;
    if (choice?.id === RANDOM) {
      if (!voice) return;
      try {
        const ids = (await voice.voices()).map((v) => v.id);
        if (!ids.length) throw new Error('There are no voices in the ElevenLabs account.');
        if (choosing.get(quiz) !== choice) return; // something else was picked meanwhile
        const allowed = ids.filter((id) => choice.from?.includes(id));
        quiz.setVoicePool(allowed.length ? allowed : ids, (text, id) => {
          const clip = voice.status(text, { ...choice, id });
          return Boolean(clip.id || clip.making);
        });
      } catch (error) {
        if (choosing.get(quiz) !== choice) return;
        problem = error.message;
      }
    }
    if (problem) voiceErrors.set(quiz, problem);
    else {
      quiz.voice = choice;
      voiceErrors.delete(quiz);
    }
    changed(quiz);
    if (!problem) prepareNext(quiz);
  }

  async function speak(quiz, text, options) {
    const before = voiceErrors.get(quiz);
    let id;
    try {
      const making = voice.speak(text, choiceFor(quiz, text), options);
      audioChanged(quiz);
      id = await making;
      voiceErrors.delete(quiz);
    } catch (error) {
      voiceErrors.set(quiz, error.message);
    }
    if (voiceErrors.get(quiz) !== before) broadcast(quiz);
    audioChanged(quiz);
    return id;
  }

  // Makes the audio for every question that has none, or a new take of them all.
  async function makeAllAudio(quiz, fresh) {
    if (audioJobs.has(quiz)) return;
    const choice = quiz.voice;
    const texts = new Set(quiz.allQuestions.map((q) => q.text));
    const queue = [...texts].filter((text) => fresh || !voice.status(text, choiceFor(quiz, text)).id);
    if (!queue.length) return;
    const job = { done: 0, total: queue.length, failed: 0, stopping: false };
    audioJobs.set(quiz, job);
    const work = async () => {
      // Whatever stops one usually stops them all, so do not keep trying.
      while (queue.length && !job.stopping && job.failed < AUDIO_MAX_FAILURES && quiz.voice === choice) {
        const text = queue.shift();
        const wanted = quiz.allQuestions.some((q) => q.text === text);
        if (wanted && !await speak(quiz, text, { fresh, retry: true })) job.failed += 1;
        job.done += 1;
      }
    };
    await Promise.all(Array.from({ length: AUDIO_WORKERS }, work));
    audioJobs.delete(quiz);
    audioChanged(quiz);
  }

  function handleAudio(quiz, msg) {
    if (!voice || !quiz.voice) return;
    if (msg.type === 'makeAllAudio') makeAllAudio(quiz, msg.fresh === true);
    if (msg.type === 'makeAudio') {
      const question = quiz.allQuestions.find((q) => q.id === msg.id);
      if (question) speak(quiz, question.text, { fresh: true });
    }
    if (msg.type === 'stopAudio' && audioJobs.has(quiz)) {
      audioJobs.get(quiz).stopping = true;
      audioChanged(quiz);
    }
  }

  // Has the next question ready before it is needed, so it plays instantly.
  function prepareNext(quiz) {
    if (!voice || !quiz.voice) return;
    const round = quiz.nextRound();
    const next = quiz.nextQuestion() ?? round?.questions.find((q) => !q.asked);
    if (next) speak(quiz, next.text);
    // From the lobby or the end of a round, an introduction comes first.
    if (quiz.rounds.length > 1 && round && !(quiz.phase !== 'lobby' && quiz.nextQuestion())) speak(quiz, introduce(quiz, round));
  }

  function introduce(quiz, round) {
    const number = `Round ${quiz.rounds.indexOf(round) + 1}`;
    const title = quiz.roundTitle(round);
    return title.toLowerCase().startsWith('round') ? `${title}.` : `${number}. ${title}.`;
  }

  async function readOut(quiz, { replay = false } = {}) {
    if (!voice || !quiz.voice) return;
    if (!['intro', 'reading', 'open'].includes(quiz.phase) && !(replay && quiz.phase === 'locked')) return;
    const text = quiz.phase === 'intro' ? introduce(quiz, quiz.round) : quiz.current?.text;
    if (!text) return;
    const { asked, turn, phase, roundId, current: question } = quiz;
    const id = await speak(quiz, text, { retry: replay });
    // Making the audio can take a moment. Stay quiet if the game has moved on.
    const current = replay
      ? quiz.asked === asked && quiz.roundId === roundId && (quiz.busy || quiz.phase === phase)
      : quiz.turn === turn && quiz.phase === phase && quiz.roundId === roundId;
    if (id && current) for (const ws of tvsOf(quiz)) send(ws, { type: 'say', id });
    if (phase === 'reading' && !replay) awaitReading(quiz, question, id);
  }

  // ---- keeping the buzzers shut until the question has been read out ----

  const canHear = (quiz) => Boolean(voice && quiz.voice) && tvsOf(quiz).some((s) => s.soundOn);

  const readings = new WeakMap(); // quiz -> { question, id, tvs, timer }, tvs being those still reading
  function awaitReading(quiz, question, id) {
    if (quiz.phase !== 'reading' || quiz.current !== question) return;
    const tvs = new Set(id ? tvsOf(quiz).filter((s) => s.soundOn) : []);
    if (!tvs.size) return void openBuzzers(quiz); // there is nothing to wait for
    const length = (voice.clip(id)?.length ?? 0) / CLIP_BYTES_PER_MS;
    const timer = setTimeout(() => {
      if (quiz.current === question) openBuzzers(quiz);
    }, length + READING_GRACE_MS).unref();
    readings.set(quiz, { question, id, tvs, timer });
  }

  // This TV has finished, or never will. The last one opens the buzzers.
  function doneReading(quiz, ws, id) {
    const reading = readings.get(quiz);
    if (!reading || reading.question !== quiz.current || (id && id !== reading.id)) return;
    if (reading.tvs.delete(ws) && !reading.tvs.size) openBuzzers(quiz);
  }

  function openBuzzers(quiz) {
    clearTimeout(readings.get(quiz)?.timer);
    readings.delete(quiz);
    if (quiz.phase !== 'reading' || quizzes.get(quiz.code) !== quiz) return;
    quiz.finishReading(now());
    changed(quiz);
  }

  async function sendVoices(ws) {
    const options = (of) => Object.entries(of).map(([id, { label }]) => ({ id, label }));
    try {
      send(ws, { type: 'voices', voices: await voice.voices(), deliveries: options(DELIVERIES), paces: options(PACES) });
    } catch (error) {
      send(ws, { type: 'voices', error: error.message });
    }
  }

  async function sendSample(quiz, ws) {
    const id = await speak(quiz, SAMPLE, { retry: true });
    send(ws, { type: 'sample', id });
  }

  // ---- the quiz assistant ----

  const agent = llm?.model ? createAgent({
    ...llm,
    search: search?.apiKey || search?.url ? createSearch(search) : undefined,
    reader: createReader(reader),
    dir: dataDir && path.join(dataDir, 'chats'),
    onEdit: changed,
    onUpdate: sendChat,
    onDone: prepareNext, // once at the end, so audio is not made for every draft
  }) : undefined;
  agent?.load([...quizzes.keys()]);

  // Only for the quiz master, as it is full of answers.
  function sendChat(quiz) {
    const chat = agent.view(quiz);
    for (const ws of room(quiz.code)) if (ws.role === 'host') send(ws, { type: 'chat', chat });
  }

  // ---- game actions ----

  function handleBuzz(quiz, ws, turn) {
    const arrived = now();
    if (!quiz.buzz(ws.playerId, turn, arrived, ws.rtt)) return;
    send(ws, { type: 'buzzed', turn });
    if (quiz.phase === 'locked') return void changed(quiz); // too late to win, but on the leaderboard
    if (quiz.buzzes.length > 1) return; // the first buzz already set the timer
    const waitingOn = [...room(quiz.code)].filter((s) => s.role === 'player' && quiz.canBuzz(s.playerId));
    setTimeout(() => {
      if (quiz.settle(turn)) changed(quiz);
    }, quiz.settleDelay(waitingOn.map((s) => s.rtt)));
  }

  function handleHost(quiz, ws, msg) {
    if (msg.type === 'voices') return void (voice && sendVoices(ws));
    if (msg.type === 'voice') return void chooseVoice(quiz, msg.choice);
    if (msg.type === 'sample') return void (voice && quiz.voice && sendSample(quiz, ws));
    if (msg.type === 'replay') return void readOut(quiz, { replay: true });
    if (['makeAudio', 'makeAllAudio', 'stopAudio'].includes(msg.type)) return void handleAudio(quiz, msg);
    if (msg.type === 'stopAgent') return void agent?.stop(quiz);
    if (msg.type === 'askAgent') {
      quiz.updatedAt = Date.now();
      saveSoon();
      return void agent?.ask(quiz, msg.text);
    }
    const askedBefore = quiz.asked;
    const isConnected = (id) => connectionsOf(quiz, id).length > 0;
    switch (msg.type) {
      case 'start': quiz.start(now(), typeof msg.id === 'string' ? msg.id : undefined, { readFirst: canHear(quiz) }); break;
      case 'openBuzzers': quiz.finishReading(now()); break;
      case 'theme': quiz.setTheme(msg.theme); break;
      case 'startRound': quiz.startRound(typeof msg.id === 'string' ? msg.id : undefined); break;
      case 'finishRound': quiz.finishRound(); break;
      case 'addRound': quiz.addRound(msg.name); break;
      case 'renameRound': quiz.renameRound(msg.id, msg.name); break;
      case 'removeRound': quiz.removeRound(msg.id); break;
      case 'hint': quiz.showHint(); break;
      case 'correct': quiz.markCorrect(); break;
      case 'wrong': quiz.markWrong(now(), isConnected); break;
      case 'close': quiz.close(); break;
      case 'finish': quiz.finish(); break;
      case 'restart': quiz.restart(); break;
      case 'score': quiz.adjustScore(msg.id, msg.delta); break;
      case 'addQuestion': quiz.addQuestion(msg.text, msg.answer, msg.roundId, msg.hint); break;
      case 'addQuestions': quiz.addQuestions(msg.questions, msg.roundId); break;
      case 'clearQuestions': quiz.clearQuestions(); break;
      case 'removeQuestion': quiz.removeQuestion(msg.id); break;
      case 'removePlayer': {
        const theirs = connectionsOf(quiz, msg.id);
        for (const s of theirs) s.playerId = undefined;
        dropPhoto(quiz.players.find((p) => p.id === msg.id)?.photo);
        quiz.removePlayer(msg.id, now(), isConnected);
        break;
      }
      default: return undefined;
    }
    changed(quiz);
    if (quiz.asked > askedBefore || (msg.type === 'startRound' && quiz.phase === 'intro')) readOut(quiz);
    prepareNext(quiz);
    return undefined;
  }

  // ---- http ----

  function newCode() {
    for (;;) {
      const code = Array.from({ length: 4 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('');
      if (!quizzes.has(code)) return code;
    }
  }

  // Anyone still connected is told. Anyone who is not finds out when they reconnect.
  function deleteQuiz(quiz) {
    quizzes.delete(quiz.code);
    for (const p of quiz.players) dropPhoto(p.photo);
    if (audioJobs.has(quiz)) audioJobs.get(quiz).stopping = true;
    agent?.drop(quiz);
    const connected = room(quiz.code);
    sockets.delete(quiz.code);
    for (const ws of connected) {
      ws.quiz = undefined;
      send(ws, { type: 'gone', ended: true, reason: 'The quiz master has deleted this quiz.' });
    }
  }

  function sweep() {
    for (const [code, quiz] of quizzes) {
      if (!room(code).size && Date.now() - quiz.updatedAt > QUIZ_TTL_MS) deleteQuiz(quiz);
    }
  }

  // Undefined if there are already too many.
  function createQuiz(title) {
    sweep();
    if (quizzes.size >= MAX_QUIZZES) return undefined;
    const quiz = new Quiz({
      code: newCode(),
      hostKey: randomBytes(18).toString('base64url'),
      title: cleanText(title, 60) || 'Quiz night',
    });
    quizzes.set(quiz.code, quiz);
    saveSoon();
    return quiz;
  }

  const mcp = createMcp({
    version,
    publicUrl,
    quizzes,
    createQuiz,
    sameKey,
    edited: (quiz) => { changed(quiz); prepareNext(quiz); },
    expiresAt: (quiz) => quiz.updatedAt + QUIZ_TTL_MS,
  });

  const json = (res, status, body, headers = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
    res.end(JSON.stringify(body));
  };

  async function handlePhoto(req, res, code) {
    // Like JSON, this content type forces a CORS preflight.
    if (req.headers['content-type'] !== 'image/jpeg') return json(res, 415, { error: 'Send a JPEG photo.' });
    const quiz = quizzes.get(code.toUpperCase());
    const player = quiz?.playerByToken(readCookie(req));
    if (!player) return json(res, 403, { error: 'Join the quiz before adding a photo.' });
    let bytes;
    try {
      bytes = await readBytes(req, MAX_PHOTO_BYTES);
    } catch {
      return json(res, 413, { error: 'That photo is too large.' }, { connection: 'close' });
    }
    if (bytes.length < 4 || bytes.readUIntBE(0, 3) !== 0xffd8ff) return json(res, 415, { error: 'Send a JPEG photo.' });
    // They, or the whole quiz, may have been removed while the photo was uploading.
    if (quizzes.get(quiz.code) !== quiz || !quiz.players.includes(player)) return json(res, 403, { error: 'Join the quiz before adding a photo.' });
    if (!player.photo && photos.size >= MAX_PHOTOS) return json(res, 503, { error: 'There is no room for more photos right now.' });
    const old = player.photo;
    player.photo = addPhoto(bytes);
    player.avatar = null;
    dropPhoto(old);
    changed(quiz);
    return json(res, 200, { ok: true });
  }

  async function handleApi(req, res, pathname) {
    if (req.method !== 'POST') return json(res, 405, { error: 'Use POST.' });
    const photo = /^\/api\/quizzes\/([A-Za-z]{4})\/photo$/.exec(pathname);
    if (photo) return handlePhoto(req, res, photo[1]);
    // Forces a CORS preflight, so other sites cannot post here from a visitor's browser.
    if (!req.headers['content-type']?.startsWith('application/json')) return json(res, 415, { error: 'Send JSON.' });
    let body;
    try {
      body = await readJson(req);
    } catch {
      return json(res, 400, { error: 'That request could not be read.' });
    }

    if (pathname === '/api/quizzes') {
      const quiz = createQuiz(body.title);
      if (!quiz) return json(res, 503, { error: 'Too many quizzes are running. Try again later.' });
      return json(res, 201, { code: quiz.code, hostKey: quiz.hostKey, title: quiz.title });
    }

    // Which of the quizzes a browser remembers can still be opened.
    if (pathname === '/api/quizzes/running') {
      const asked = Array.isArray(body.quizzes) ? body.quizzes : [];
      const running = asked.filter((q) => quizzes.has(q?.code) && sameKey(q.hostKey, quizzes.get(q.code).hostKey));
      return json(res, 200, { running: running.map((q) => q.code) });
    }

    const remove = /^\/api\/quizzes\/([A-Za-z]{4})\/delete$/.exec(pathname);
    if (remove) {
      const quiz = quizzes.get(remove[1].toUpperCase());
      if (quiz) {
        if (!sameKey(body.hostKey, quiz.hostKey)) return json(res, 403, { error: 'Only the quiz master can delete this quiz.' });
        deleteQuiz(quiz);
        save(); // straight away, so a crash cannot bring it back
      }
      return json(res, 200, { ok: true }); // already gone is what they wanted
    }

    const pick = /^\/api\/quizzes\/([A-Za-z]{4})\/avatar$/.exec(pathname);
    if (pick) {
      const quiz = quizzes.get(pick[1].toUpperCase());
      const player = quiz?.playerByToken(readCookie(req));
      if (!player) return json(res, 403, { error: 'Join the quiz before picking an avatar.' });
      if (!AVATARS.includes(body.avatar)) return json(res, 400, { error: 'Pick one of the avatars shown.' });
      dropPhoto(player.photo);
      player.photo = null;
      player.avatar = body.avatar;
      changed(quiz);
      return json(res, 200, { ok: true });
    }

    const join = /^\/api\/quizzes\/([A-Za-z]{4})\/join$/.exec(pathname);
    if (!join) return json(res, 404, { error: 'Not found.' });
    const quiz = quizzes.get(join[1].toUpperCase());
    if (!quiz) return json(res, 404, { error: 'There is no quiz with that code.' });
    const token = readCookie(req) ?? randomBytes(24).toString('base64url');
    const { error } = quiz.join(token, body.name);
    if (error) return json(res, 409, { error });
    changed(quiz);
    const secure = req.headers['x-forwarded-proto']?.startsWith('https') ? '; Secure' : '';
    return json(res, 200, { ok: true }, {
      'set-cookie': `${COOKIE}=${token}; Path=${basePath}/; Max-Age=2592000; HttpOnly; SameSite=Lax${secure}`,
    });
  }

  function pageFor(pathname) {
    if (pathname === '/') return '/home.html';
    if (/^\/host\/[A-Za-z]{4}$/.test(pathname)) return '/host.html';
    if (/^\/tv\/[A-Za-z]{4}$/.test(pathname)) return '/tv.html';
    if (/^\/[A-Za-z]{4}$/.test(pathname)) return '/play.html';
    return pathname;
  }

  // Groups requests by kind, keeping quiz codes and ids out of span names.
  function nameSpan(req, pathname) {
    const span = trace.getActiveSpan();
    if (!span) return;
    const code = /^\/(?:api\/quizzes\/|host\/|tv\/)?([A-Za-z]{4})(?:\/|$)/.exec(pathname)?.[1];
    const route = pathname
      .replace(/^(\/api\/quizzes|\/host|\/tv|)\/[A-Za-z]{4}(?=\/|$)/, '$1/:code')
      .replace(/^\/(photos|audio)\/.*/, '/$1/:id');
    if (code) span.setAttribute('quiz.code', code.toUpperCase());
    if (!route.startsWith('/api/') && !route.includes('/:') && route !== '/' && route !== '/config.json' && route !== '/mcp' && !assets.has(route)) return;
    span.setAttribute('http.route', route);
    span.updateName(`${req.method} ${route}`);
  }

  const server = http.createServer((req, res) => {
    const pathname = localPath(req.url);
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    if (basePath && pathname === basePath) {
      res.writeHead(308, { location: `${basePath}/` }); // relative links need the slash
      return res.end();
    }
    nameSpan(req, pathname);
    if (pathname === '/healthz') return json(res, 200, { ok: true });
    if (pathname === '/config.json') return json(res, 200, { publicUrl });
    if (pathname === '/mcp') return mcp.handle(req, res);
    if (pathname.startsWith('/api/')) {
      return handleApi(req, res, pathname).catch((error) => {
        console.error(error);
        trace.getActiveSpan()?.recordException(error);
        if (!res.headersSent) json(res, 500, { error: 'Something went wrong.' });
      });
    }
    const photo = photos.get(/^\/photos\/([\w-]{16})\.jpg$/.exec(pathname)?.[1]);
    if (photo && req.method === 'GET') {
      res.writeHead(200, {
        'content-type': 'image/jpeg', 'content-length': photo.length, 'cache-control': 'private, max-age=86400, immutable',
      });
      return res.end(photo);
    }
    const clip = voice?.clip(/^\/audio\/([\w-]{41})\.mp3$/.exec(pathname)?.[1]);
    if (clip && req.method === 'GET') {
      res.writeHead(200, {
        'content-type': 'audio/mpeg', 'content-length': clip.length, 'cache-control': 'private, max-age=86400, immutable',
      });
      return res.end(clip);
    }
    const asset = assets.get(pageFor(pathname));
    if (!asset || (req.method !== 'GET' && req.method !== 'HEAD')) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      return res.end('Not found');
    }
    res.writeHead(200, {
      'content-type': asset.type,
      'content-length': asset.body.length,
      'cache-control': pathname === '/font.woff2' || /^\/(avatars|buzzers)\//.test(pathname) ? 'public, max-age=604800' : 'no-cache',
      'content-security-policy':
        "default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    });
    return res.end(req.method === 'HEAD' ? undefined : asset.body);
  });

  // ---- websockets ----

  const wss = new WebSocketServer({ server, maxPayload: 512 * 1024 }); // room for a full question list
  wss.shouldHandle = (req) => localPath(req.url) === '/ws';

  function ping(ws) {
    if (ws.pingSentAt === undefined) {
      ws.pingSentAt = now();
      ws.ping();
    }
  }

  function hello(ws, msg) {
    const quiz = typeof msg.code === 'string' ? quizzes.get(msg.code.toUpperCase()) : undefined;
    if (!quiz) return send(ws, { type: 'gone', ended: true, reason: 'There is no quiz with that code. It may have ended or been deleted.' });
    if (!['host', 'tv', 'player'].includes(msg.role)) return undefined;
    if (msg.role === 'host' && !sameKey(msg.key, quiz.hostKey)) {
      return send(ws, { type: 'gone', reason: 'This is not the quiz master link. Open the full link you were given when you created the quiz.' });
    }
    ws.quiz = quiz;
    ws.role = msg.role;
    ws.soundOn = msg.soundOn === true;
    if (ws.role === 'player') ws.playerId = quiz.playerByToken(ws.token)?.id;
    if (!sockets.has(quiz.code)) sockets.set(quiz.code, new Set());
    room(quiz.code).add(ws);
    broadcast(quiz);
    if (agent && ws.role === 'host') send(ws, { type: 'chat', chat: agent.view(quiz) });
    return undefined;
  }

  const MESSAGES = new Set(['hello', 'sound', 'said', 'openBuzzers', 'buzz', 'buzzer', 'voices', 'sample', 'replay', 'start', 'voice', 'theme', 'hint',
    'correct', 'wrong', 'close', 'finish', 'restart', 'score', 'addQuestion', 'addQuestions', 'clearQuestions',
    'removeQuestion', 'removePlayer', 'makeAudio', 'makeAllAudio', 'stopAudio', 'askAgent', 'stopAgent',
    'startRound', 'finishRound', 'addRound', 'renameRound', 'removeRound']);

  // One span per message. Names, questions and keys are never recorded.
  function handleMessage(ws, msg) {
    tracer.startActiveSpan(`ws ${MESSAGES.has(msg.type) ? msg.type : 'unknown'}`, (span) => {
      try {
        dispatch(ws, msg);
      } catch (error) {
        span.recordException(error);
        span.setStatus({ code: SpanStatusCode.ERROR });
        throw error;
      } finally {
        if (ws.quiz) {
          span.setAttributes({
            'quiz.code': ws.quiz.code, 'quiz.role': ws.role, 'quiz.phase': ws.quiz.phase,
            'quiz.players': ws.quiz.players.length, 'quiz.connections': room(ws.quiz.code).size, 'quiz.rtt_ms': ws.rtt,
          });
        }
        span.end();
      }
    });
  }

  function dispatch(ws, msg) {
    if (!ws.quiz) {
      if (msg.type === 'hello') hello(ws, msg);
    } else if (ws.role === 'host') {
      handleHost(ws.quiz, ws, msg);
    } else if (ws.role === 'tv' && msg.type === 'sound') {
      ws.soundOn = msg.on === true;
      broadcast(ws.quiz);
      if (!ws.soundOn) doneReading(ws.quiz, ws);
    } else if (ws.role === 'tv' && msg.type === 'said' && typeof msg.id === 'string') {
      doneReading(ws.quiz, ws, msg.id);
    } else if (ws.role === 'player' && msg.type === 'buzz' && ws.playerId) {
      handleBuzz(ws.quiz, ws, msg.turn);
    } else if (ws.role === 'player' && msg.type === 'buzzer' && ws.playerId) {
      if (ws.quiz.chooseBuzzer(ws.playerId, msg.id)) changed(ws.quiz);
    }
  }

  wss.on('connection', (ws, req) => {
    ws.token = readCookie(req);
    ws.rtt = 0;
    ws.rtts = [];
    ws.missed = 0;
    ws.on('error', () => {});
    ws.on('pong', () => {
      if (ws.pingSentAt === undefined) return;
      // The lowest recent sample: phones doze between packets, and a one-off
      // slow pong must not turn into a head start.
      ws.rtts = [...ws.rtts, now() - ws.pingSentAt].slice(-6);
      ws.rtt = Math.min(...ws.rtts);
      ws.pingSentAt = undefined;
      ws.missed = 0;
    });
    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw);
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object') return;
      handleMessage(ws, msg);
    });
    ws.on('close', () => {
      if (!ws.quiz) return;
      room(ws.quiz.code).delete(ws);
      if (!room(ws.quiz.code).size) sockets.delete(ws.quiz.code);
      broadcast(ws.quiz);
      doneReading(ws.quiz, ws);
    });
    ping(ws);
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.pingSentAt !== undefined && ++ws.missed >= 3) {
        ws.terminate();
        continue;
      }
      ping(ws);
      send(ws, { type: 'beat' }); // browsers cannot see pings; this lets them spot a dead link
    }
  }, HEARTBEAT_MS);
  const sweeper = setInterval(sweep, 60 * 60 * 1000);

  async function close() {
    clearInterval(heartbeat);
    clearInterval(sweeper);
    for (const timer of audioTimers.values()) clearTimeout(timer);
    for (const job of audioJobs.values()) job.stopping = true;
    agent?.close();
    save();
    mcp.close();
    for (const ws of wss.clients) ws.close(1001);
    // Do not let one stalled client hold up a redeploy.
    setTimeout(() => {
      for (const ws of wss.clients) ws.terminate();
      server.closeAllConnections();
    }, 500).unref();
    wss.close();
    await new Promise((resolve) => server.close(resolve));
    clearTimeout(saveTimer);
  }

  return { server, close };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 3000;
  const app = createApp({
    dataDir: process.env.DATA_DIR || path.join(root, 'data'),
    version: process.env.APP_VERSION || undefined,
    publicUrl: (process.env.PUBLIC_URL || '').replace(/\/+$/, ''),
    elevenLabs: {
      apiKey: process.env.ELEVENLABS_API_KEY,
      model: process.env.ELEVENLABS_MODEL || undefined,
      dailyCharacters: Number(process.env.ELEVENLABS_DAILY_CHARACTERS) || undefined,
    },
    llm: {
      baseUrl: process.env.LLM_BASE_URL || undefined,
      apiKey: process.env.LLM_API_KEY,
      model: process.env.LLM_MODEL,
      dailyTokens: Number(process.env.LLM_DAILY_TOKENS) || undefined,
      vision: process.env.LLM_VISION === 'true',
    },
    search: {
      url: process.env.SEARCH_URL || undefined,
      apiKey: process.env.SEARCH_API_KEY,
      dailySearches: Number(process.env.SEARCH_DAILY_LIMIT) || undefined,
    },
    reader: {
      dailyPages: Number(process.env.READER_DAILY_LIMIT) || undefined,
      allowPrivate: process.env.READER_ALLOW_PRIVATE === 'true',
    },
  });
  app.server.listen(port, () => console.log(`Thingamaquiz is running on http://localhost:${port}`));
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => app.close().then(() => globalThis.flushTelemetry?.()).then(() => process.exit(0)));
  }
}
