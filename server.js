import http from 'node:http';
import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Quiz, cleanText } from './quiz.js';

const MAX_QUIZZES = 2000;
const QUIZ_TTL_MS = 48 * 60 * 60 * 1000;
const HEARTBEAT_MS = 4000;
const COOKIE = 'quiz_player';
// No vowels, so codes never spell anything (and never collide with a page name).
const CODE_LETTERS = 'BCDFGHJKLMNPQRSTVWXZ';

const root = path.dirname(fileURLToPath(import.meta.url));
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2',
};

// Every file we serve is read once at startup, so there are no paths to traverse.
function loadAssets() {
  const read = (file) => {
    const type = TYPES[path.extname(file)];
    if (!type) throw new Error(`No content type for ${file}`);
    return { body: readFileSync(file), type };
  };
  const assets = new Map();
  for (const name of ['app.css', 'common.js', 'home.js', 'host.js', 'play.js', 'tv.js', 'favicon.svg',
    'home.html', 'host.html', 'play.html', 'tv.html']) {
    assets.set(`/${name}`, read(path.join(root, 'public', name)));
  }
  const packageDir = (name) => path.join(root, 'node_modules', name);
  assets.set('/font.woff2', read(path.join(packageDir('@fontsource-variable/bricolage-grotesque'),
    'files/bricolage-grotesque-latin-wght-normal.woff2')));
  assets.set('/qrcode.js', read(path.join(packageDir('qrcode-generator'), 'dist/qrcode.mjs')));
  return assets;
}

const now = () => performance.now();
const sameKey = (a, b) =>
  typeof a === 'string' && a.length === b.length && Buffer.byteLength(a) === Buffer.byteLength(b) &&
  timingSafeEqual(Buffer.from(a), Buffer.from(b));

function readCookie(req) {
  const match = /(?:^|;\s*)quiz_player=([\w-]{32})(?:;|$)/.exec(req.headers.cookie ?? '');
  return match?.[1];
}

async function readJson(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 10_000) throw new Error('too large');
  }
  const data = JSON.parse(body);
  if (!data || typeof data !== 'object') throw new Error('not an object');
  return data;
}

export function createApp({ dataDir, publicUrl = '' } = {}) {
  const assets = loadAssets();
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
        : (shared[ws.role] ??= quiz.view(ws.role, { isConnected }));
      send(ws, { type: 'state', state: view });
    }
  }

  function changed(quiz) {
    quiz.updatedAt = Date.now();
    saveSoon();
    broadcast(quiz);
  }

  // ---- game actions ----

  function handleBuzz(quiz, ws, round) {
    const arrived = now();
    if (!quiz.buzz(ws.playerId, round, arrived, ws.rtt)) return;
    send(ws, { type: 'buzzed', round });
    if (quiz.buzzes.length > 1) return; // the first buzz already set the timer
    const waitingOn = [...room(quiz.code)].filter((s) => s.role === 'player' && quiz.canBuzz(s.playerId));
    setTimeout(() => {
      if (quiz.settle(round)) changed(quiz);
    }, quiz.settleDelay(waitingOn.map((s) => s.rtt)));
  }

  function handleHost(quiz, msg) {
    const isConnected = (id) => connectionsOf(quiz, id).length > 0;
    switch (msg.type) {
      case 'start': quiz.start(now(), typeof msg.id === 'string' ? msg.id : undefined); break;
      case 'correct': quiz.markCorrect(); break;
      case 'wrong': quiz.markWrong(now(), isConnected); break;
      case 'close': quiz.close(); break;
      case 'finish': quiz.finish(); break;
      case 'restart': quiz.restart(); break;
      case 'score': quiz.adjustScore(msg.id, msg.delta); break;
      case 'addQuestion': quiz.addQuestion(msg.text, msg.answer); break;
      case 'removeQuestion': quiz.removeQuestion(msg.id); break;
      case 'removePlayer': {
        const theirs = connectionsOf(quiz, msg.id);
        for (const s of theirs) s.playerId = undefined;
        quiz.removePlayer(msg.id, isConnected);
        break;
      }
      default: return;
    }
    changed(quiz);
  }

  // ---- http ----

  function newCode() {
    for (;;) {
      const code = Array.from({ length: 4 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join('');
      if (!quizzes.has(code)) return code;
    }
  }

  function sweep() {
    for (const [code, quiz] of quizzes) {
      if (!room(code).size && Date.now() - quiz.updatedAt > QUIZ_TTL_MS) quizzes.delete(code);
    }
  }

  const json = (res, status, body, headers = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers });
    res.end(JSON.stringify(body));
  };

  async function handleApi(req, res, pathname) {
    if (req.method !== 'POST') return json(res, 405, { error: 'Use POST.' });
    // Forces a CORS preflight, so other sites cannot post here from a visitor's browser.
    if (!req.headers['content-type']?.startsWith('application/json')) return json(res, 415, { error: 'Send JSON.' });
    let body;
    try {
      body = await readJson(req);
    } catch {
      return json(res, 400, { error: 'That request could not be read.' });
    }

    if (pathname === '/api/quizzes') {
      sweep();
      if (quizzes.size >= MAX_QUIZZES) return json(res, 503, { error: 'Too many quizzes are running. Try again later.' });
      const quiz = new Quiz({
        code: newCode(),
        hostKey: randomBytes(18).toString('base64url'),
        title: cleanText(body.title, 60) || 'Quiz night',
      });
      quizzes.set(quiz.code, quiz);
      saveSoon();
      return json(res, 201, { code: quiz.code, hostKey: quiz.hostKey });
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
      'set-cookie': `${COOKIE}=${token}; Path=/; Max-Age=2592000; HttpOnly; SameSite=Lax${secure}`,
    });
  }

  function pageFor(pathname) {
    if (pathname === '/') return '/home.html';
    if (/^\/host\/[A-Za-z]{4}$/.test(pathname)) return '/host.html';
    if (/^\/tv\/[A-Za-z]{4}$/.test(pathname)) return '/tv.html';
    if (/^\/[A-Za-z]{4}$/.test(pathname)) return '/play.html';
    return pathname;
  }

  const server = http.createServer((req, res) => {
    const pathname = req.url.split('?')[0];
    res.setHeader('x-content-type-options', 'nosniff');
    res.setHeader('referrer-policy', 'no-referrer');
    if (pathname === '/healthz') return json(res, 200, { ok: true });
    if (pathname === '/config.json') return json(res, 200, { publicUrl });
    if (pathname.startsWith('/api/')) {
      return handleApi(req, res, pathname).catch((error) => {
        console.error(error);
        if (!res.headersSent) json(res, 500, { error: 'Something went wrong.' });
      });
    }
    const asset = assets.get(pageFor(pathname));
    if (!asset || (req.method !== 'GET' && req.method !== 'HEAD')) {
      res.writeHead(404, { 'content-type': 'text/plain' });
      return res.end('Not found');
    }
    res.writeHead(200, {
      'content-type': asset.type,
      'content-length': asset.body.length,
      'cache-control': pathname === '/font.woff2' ? 'public, max-age=604800' : 'no-cache',
      'content-security-policy':
        "default-src 'self'; connect-src 'self' ws: wss:; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
    });
    return res.end(req.method === 'HEAD' ? undefined : asset.body);
  });

  // ---- websockets ----

  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 8 * 1024 });

  function ping(ws) {
    if (ws.pingSentAt === undefined) {
      ws.pingSentAt = now();
      ws.ping();
    }
  }

  function hello(ws, msg) {
    const quiz = typeof msg.code === 'string' ? quizzes.get(msg.code.toUpperCase()) : undefined;
    if (!quiz) return send(ws, { type: 'gone', reason: 'There is no quiz with that code. It may have ended.' });
    if (!['host', 'tv', 'player'].includes(msg.role)) return undefined;
    if (msg.role === 'host' && !sameKey(msg.key, quiz.hostKey)) {
      return send(ws, { type: 'gone', reason: 'This is not the quiz master link. Open the full link you were given when you created the quiz.' });
    }
    ws.quiz = quiz;
    ws.role = msg.role;
    if (ws.role === 'player') ws.playerId = quiz.playerByToken(ws.token)?.id;
    if (!sockets.has(quiz.code)) sockets.set(quiz.code, new Set());
    room(quiz.code).add(ws);
    return broadcast(quiz);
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
      if (!ws.quiz) {
        if (msg.type === 'hello') hello(ws, msg);
      } else if (ws.role === 'host') {
        handleHost(ws.quiz, msg);
      } else if (ws.role === 'player' && msg.type === 'buzz' && ws.playerId) {
        handleBuzz(ws.quiz, ws, msg.round);
      }
    });
    ws.on('close', () => {
      if (!ws.quiz) return;
      room(ws.quiz.code).delete(ws);
      if (!room(ws.quiz.code).size) sockets.delete(ws.quiz.code);
      broadcast(ws.quiz);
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
    save();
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
    publicUrl: (process.env.PUBLIC_URL || '').replace(/\/+$/, ''),
  });
  app.server.listen(port, () => console.log(`Quiz button is running on http://localhost:${port}`));
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => app.close().then(() => process.exit(0)));
  }
}
