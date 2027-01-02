import qrcode from './qrcode.js';

// Where the app lives, with a trailing slash. It may be under a path, such as
// https://example.com/quiz/, so every URL is built from this.
export const appUrl = new URL('.', import.meta.url).href;

export const $ = (id) => document.getElementById(id);

// Builds an element. Text always goes in as text, so names cannot inject markup.
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (key === 'vars') for (const [name, v] of Object.entries(value)) el.style.setProperty(`--${name}`, v);
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...children.flat().filter((c) => c !== undefined && c !== null && c !== false));
  return el;
}

// Redraws a region only when its data changed, so focus and animations survive.
const drawn = new WeakMap();
export function region(el, data, draw) {
  const key = JSON.stringify(data);
  if (drawn.get(el) === key) return;
  drawn.set(el, key);
  el.replaceChildren(...[draw()].flat().filter(Boolean));
}

// A player's photo or chosen avatar, or their initial, on their colour.
export function avatar({ name, colour, photo, avatar: picked }) {
  return h('span', { class: 'avatar', vars: { c: colour }, 'aria-hidden': 'true' },
    photo ? h('img', { src: `${appUrl}photos/${photo}.jpg`, alt: '' })
      : picked ? h('img', { src: `${appUrl}avatars/${picked}.svg`, alt: '' })
      : [...name][0].toUpperCase());
}

const plurals = new Intl.PluralRules('en', { type: 'ordinal' });
export const ordinal = (n) => `${n}${{ one: 'st', two: 'nd', few: 'rd', other: 'th' }[plurals.select(n)]}`;
export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
export const seconds = (ms) => `${(ms / 1000).toFixed(4)}s`;
export const codeFromPath = () => location.pathname.split('/').pop().toUpperCase();

export async function post(url, body) {
  try {
    const res = await fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    const data = await res.json();
    return res.ok ? data : { error: data.error };
  } catch {
    return { error: 'Could not reach the quiz. Check your connection and try again.' };
  }
}

// The quizzes this browser runs, newest first: [{ code, hostKey, title }].
const SAVED = 'thingamaquiz.quizzes';
const MAX_SAVED = 100;
export function savedQuizzes() {
  try {
    const list = JSON.parse(localStorage.getItem(SAVED));
    return Array.isArray(list) ? list.filter((q) => q?.code && q.hostKey) : [];
  } catch {
    return [];
  }
}
function store(list) {
  try { localStorage.setItem(SAVED, JSON.stringify(list.slice(0, MAX_SAVED))); } catch { /* private mode */ }
}
export function rememberQuiz({ code, hostKey, title }) {
  store([{ code, hostKey, title }, ...savedQuizzes().filter((q) => q.code !== code)]);
}
// The key matters: a code can be used again once its quiz has gone.
export function forgetQuiz({ code, hostKey }) {
  store(savedQuizzes().filter((q) => q.code !== code || q.hostKey !== hostKey));
}

// Asks first. Resolves with { cancelled }, { error } or { ok }.
export async function deleteQuiz({ code, hostKey, title }) {
  if (!confirm(`Delete ${title}? This ends it for everyone and removes its questions, players and scores. You cannot undo this.`)) return { cancelled: true };
  const result = await post(`${appUrl}api/quizzes/${code}/delete`, { hostKey });
  if (result.ok) forgetQuiz({ code, hostKey });
  return result;
}

export function showError(form, message) {
  const el = form.querySelector('.error');
  el.textContent = message ?? '';
  el.hidden = !message;
}

// The address players use. PUBLIC_URL wins if the server has one.
export async function joinUrl(code) {
  let base = appUrl.replace(/\/$/, '');
  try {
    base = (await (await fetch(`${appUrl}config.json`)).json()).publicUrl || base;
  } catch { /* fall back to the address this page came from */ }
  return `${base}/${code}`;
}
export const withoutScheme = (url) => url.replace(/^https?:\/\//, '');

export function qr(text) {
  const code = qrcode(0, 'M');
  code.addData(text);
  code.make();
  const n = code.getModuleCount();
  let d = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (code.isDark(y, x)) d += `M${x} ${y}h1v1h-1z`;
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', `-4 -4 ${n + 8} ${n + 8}`);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', `QR code for ${text}`);
  svg.setAttribute('shape-rendering', 'crispEdges');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}

// A socket that keeps itself alive: reconnects on drop, on wake, and when the
// server's regular beat goes quiet.
export function connect(hello, { onState, onMessage, onGone }) {
  const notice = $('notice');
  let ws;
  let lastHeard = 0;
  let retry = 0;
  let timer;
  let stopped = false;
  let lostTimer;

  const say = (text) => { notice.textContent = text ?? ''; notice.hidden = !text; };

  function open() {
    clearTimeout(timer);
    if (ws) { ws.onclose = null; ws.onmessage = null; ws.close(); }
    lastHeard = Date.now();
    ws = new WebSocket(`${appUrl.replace(/^http/, 'ws')}ws`);
    ws.onopen = () => ws.send(JSON.stringify({ type: 'hello', ...hello }));
    ws.onmessage = (event) => {
      lastHeard = Date.now();
      const msg = JSON.parse(event.data);
      if (msg.type === 'gone') {
        stopped = true;
        clearTimeout(lostTimer);
        say(msg.reason);
        // Nobody can press anything on a cast TV.
        if (hello.role !== 'tv') notice.append(' ', h('a', { href: appUrl }, 'Go to the home page'));
        document.body.classList.add('gone');
        ws.close();
        onGone?.(msg);
      } else if (msg.type === 'state') {
        retry = 0;
        clearTimeout(lostTimer);
        lostTimer = undefined;
        say();
        onState(msg.state);
      } else onMessage?.(msg);
    };
    ws.onclose = lost;
  }

  function lost() {
    if (stopped) return;
    lostTimer ??= setTimeout(() => say('Reconnecting…'), 700);
    clearTimeout(timer);
    timer = setTimeout(open, Math.min(4000, 250 * 2 ** retry++) * (0.7 + Math.random() * 0.6));
  }

  const check = () => {
    if (stopped) return;
    if (ws.readyState === WebSocket.OPEN && Date.now() - lastHeard > 10_000) open();
  };
  setInterval(check, 2000);
  addEventListener('online', () => { if (!stopped) open(); });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || stopped) return;
    if (ws.readyState > WebSocket.OPEN) open(); else check();
  });

  open();
  return {
    reopen: open,
    send(message) {
      if (ws.readyState !== WebSocket.OPEN) return false;
      ws.send(JSON.stringify(message));
      return true;
    },
  };
}

// Stops the screen going to sleep mid-quiz (needs https).
export function keepAwake() {
  const lock = () => {
    if (document.visibilityState === 'visible') navigator.wakeLock?.request('screen').catch(() => {});
  };
  document.addEventListener('visibilitychange', lock);
  lock();
}
