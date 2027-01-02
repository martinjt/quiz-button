import { createBuzzerPlayer } from './buzzers.js';
import { createCelebrations } from './celebrate.js';
import { $, appUrl, avatar, codeFromPath, connect, h, joinUrl, keepAwake, plural, qr, region, seconds, withoutScheme } from './common.js';
import { decor } from './decor.js';

const code = codeFromPath();
const url = await joinUrl(code);
let last;

// ---- sound ----

const audio = window.AudioContext ? new AudioContext() : undefined;
const buzzers = audio && createBuzzerPlayer(audio);
function tone(freq, at, length, type = 'square', volume = 0.12) {
  if (audio?.state !== 'running') return;
  const osc = audio.createOscillator();
  const gain = audio.createGain();
  const t = audio.currentTime + at;
  osc.type = type;
  osc.frequency.value = freq;
  gain.gain.setValueAtTime(volume, t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + length);
  osc.connect(gain).connect(audio.destination);
  osc.start(t);
  osc.stop(t + length);
}
const sounds = {
  intro: () => [392, 523, 659].forEach((f, i) => tone(f, i * 0.12, 0.35, 'triangle', 0.3)),
  roundEnd: () => [659, 523, 659, 784].forEach((f, i) => tone(f, i * 0.12, 0.3, 'triangle', 0.3)),
  open: () => { tone(660, 0, 0.12, 'triangle', 0.3); tone(990, 0.1, 0.25, 'triangle', 0.3); },
  locked: async ({ winner }) => {
    // Playing while sound is blocked would queue it up for later.
    if (winner.buzzer && audio?.state === 'running' && await buzzers.play(winner.buzzer)) return;
    tone(196, 0, 0.55);
    tone(147, 0, 0.55);
  },
  correct: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, i * 0.09, 0.3, 'triangle', 0.3)),
  nobody: () => { tone(220, 0, 0.25, 'triangle', 0.3); tone(165, 0.2, 0.45, 'triangle', 0.3); },
};

// ---- celebrations ----

// A burst of noise that gets duller as it dies away: a thump or a crackle.
let noise;
function boom(length, from, to, volume) {
  if (audio?.state !== 'running') return;
  if (!noise) {
    noise = audio.createBuffer(1, audio.sampleRate, audio.sampleRate);
    const samples = noise.getChannelData(0);
    for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;
  }
  const source = audio.createBufferSource();
  const filter = audio.createBiquadFilter();
  const gain = audio.createGain();
  const t = audio.currentTime;
  source.buffer = noise;
  filter.type = 'lowpass';
  filter.frequency.setValueAtTime(from, t);
  filter.frequency.exponentialRampToValueAtTime(to, t + length);
  gain.gain.setValueAtTime(volume, t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + length);
  source.connect(filter).connect(gain).connect(audio.destination);
  source.start(t);
  source.stop(t + length);
}
const celebrations = createCelebrations($('celebrate'), {
  bang: (kind) => (kind === 'cannon' ? boom(0.5, 2400, 90, 0.5) : boom(0.8, 900, 120, 0.22)),
});

// The browser may hold sound back until someone clicks. The quiz master is told
// too, since nobody may be near the TV.
const hello = { role: 'tv', code, soundOn: audio?.state === 'running' };
let promptOver = false;
function showSoundPrompt() {
  $('sound').hidden = !audio || audio.state === 'running' || (promptOver && !last?.voice && last?.phase !== 'lobby');
}
if (audio) {
  audio.onstatechange = () => {
    hello.soundOn = audio.state === 'running';
    socket.send({ type: 'sound', on: hello.soundOn });
    showSoundPrompt();
  };
  addEventListener('pointerdown', () => audio.resume());
  addEventListener('keydown', () => audio.resume());
  setTimeout(() => { promptOver = true; showSoundPrompt(); }, 15_000);
}

// Reading the question out. Starting one clip, or a buzz, cuts off the last.
// The server is told when one ends (or cannot play), as the buzzers wait for it.
let speaking;
let speech = 0;
function hush() {
  speech += 1;
  speaking?.stop();
  speaking = undefined;
}
async function say(id) {
  hush();
  const mine = speech;
  const done = () => { if (mine === speech) socket.send({ type: 'said', id }); };
  if (audio?.state !== 'running') return void done();
  try {
    const res = await fetch(`${appUrl}audio/${id}.mp3`);
    if (!res.ok) return void done();
    const buffer = await audio.decodeAudioData(await res.arrayBuffer());
    if (mine !== speech) return;
    speaking = audio.createBufferSource();
    speaking.buffer = buffer;
    speaking.connect(audio.destination);
    speaking.onended = done;
    speaking.start(audio.currentTime + 0.35); // lets a chime finish
  } catch (error) {
    console.error('Could not play the question:', error);
    done();
  }
}

// ---- pieces ----

const bigName = (text) => h('p', { class: 'big-name' }, text);
// How to join, on every screen until the quiz ends, so nobody has to wait for
// the next question. At the foot of the screens that need their full width.
const corner = (place = '') => h('aside', { class: `corner ${place}` }, h('div', { class: 'qr' }, qr(url)), h('p', {}, 'Join in', h('strong', {}, code)));
const questionText = (text) => h('p', { class: `tv-question${text.length > 80 ? ' long' : ''}` }, text);
// Always bigger than who got the point. Long answers step down to fit the
// column, and --word keeps a long single word from being split across lines.
function answerText(text) {
  const size = text.length > 70 ? ' longer' : text.length > 24 ? ' long' : '';
  const word = Math.max(...text.split(/\s+/).map((w) => [...w].length));
  return h('p', { class: `tv-reveal${size}`, vars: { word } }, h('small', {}, 'Answer'), text);
}

// Names whoever is in front: "Ann wins", "Ann and Bob tie" or a crowd.
function champions(players, key, wins, nobody) {
  const top = Math.max(0, ...players.map((p) => p[key]));
  const names = top > 0 ? players.filter((p) => p[key] === top).map((p) => p.name) : [];
  const text = !names.length ? nobody : names.length > 3 ? `${names.length}-way tie!`
    : names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)} tie!` : `${names[0]} ${wins}!`;
  return { text, top };
}

function scores(players, max, { gained = false } = {}) {
  const shown = players.slice(0, max);
  return h('ol', { class: 'scores' }, shown.map((p) =>
    h('li', { vars: { c: p.colour } }, avatar(p), h('span', { class: 'name' }, p.name),
      gained && p.roundScore > 0 && h('span', { class: 'gained' }, `+${p.roundScore}`), h('strong', {}, String(p.score)))));
}

// Everyone who has buzzed, fastest first, growing as more people do.
function buzzTimes(leaderboard, max = 6) {
  const extra = leaderboard.length - max;
  return [
    ...leaderboard.slice(0, max).map((b) =>
      h('li', { vars: { c: b.colour } }, avatar(b), h('span', { class: 'name' }, b.name), h('strong', {}, seconds(b.ms)))),
    extra > 0 && h('li', { class: 'more' }, `and ${extra} more`),
  ];
}

function lobby(s) {
  const extra = s.players.length - 18;
  return h('div', { class: 'tv-lobby' },
    h('div', { class: 'lobby-text' },
      h('h1', {}, s.title),
      h('p', { class: 'lobby-how' }, 'Scan to get your button, or go to'),
      h('p', { class: 'lobby-url' }, withoutScheme(url)),
      h('ul', { class: 'chips' }, s.players.slice(0, 18).map((p) =>
        h('li', { class: p.connected ? '' : 'away', vars: { c: p.colour } }, avatar(p), p.name)),
      extra > 0 && h('li', { class: 'more' }, `and ${extra} more`)),
      !s.players.length && h('p', { class: 'lobby-how' }, 'Waiting for the first player.')),
    h('div', { class: 'qr' }, qr(url)));
}

// Everyone playing, along the bottom of the question. Picks the largest avatar
// that fits them all in a band 160 units wide (100 units = screen height).
function crowdSize(count) {
  for (let size = 20; size > 4; size--) {
    const label = size >= 8 ? 4.5 : 1;
    const perRow = Math.floor(160 / (size * 1.25 + 1));
    if (Math.ceil(count / perRow) * (size + label) <= 36) return size;
  }
  return 4;
}
function crowd(players) {
  return players.map((p) => h('li', { class: p.lockedOut ? 'sitting-out' : p.connected ? '' : 'away' },
    avatar(p), h('span', { class: 'name' }, p.name)));
}

// Shrinks the main name (player or quiz title) from its stylesheet size until everything stacked with it
// fits the height of the screen and no word is wider than its column. Layout
// sizes are used because they ignore the entrance animation.
function fitName() {
  const el = $('screen').querySelector('.big-name, .tv-headline, .tv-lobby h1');
  if (!el) return;
  el.style.fontSize = '';
  const { firstElementChild: first, lastElementChild: end } = el.parentElement;
  const height = el.closest('.tv-centre, .tv-split, .tv-lobby').clientHeight;
  const fits = () => el.scrollWidth <= el.clientWidth && end.offsetTop + end.offsetHeight - first.offsetTop <= height;
  if (fits()) return;
  let low = 0;
  let high = parseFloat(getComputedStyle(el).fontSize);
  while (high - low > 0.5) {
    const size = (low + high) / 2;
    el.style.fontSize = `${size}px`;
    if (fits()) low = size; else high = size;
  }
  el.style.fontSize = `${low}px`;
}
addEventListener('resize', fitName);
document.fonts.addEventListener('loadingdone', fitName);

const asking = (s) => s.phase === 'reading' || s.phase === 'open';

// Only what each screen shows, so someone joining does not replay an animation.
function shownData(s) {
  if (s.phase === 'intro') return [s.phase, s.round];
  if (asking(s)) return ['asking', s.asked, s.question, s.hint]; // stays put as the buzzers open
  if (s.phase === 'locked') return [s.phase, s.turn, s.winner, s.question];
  const { theme, ...rest } = s; // changing the theme only changes colours and decorations
  return rest;
}

const winnersOf = ({ players }) => players.filter((p) => p.score > 0 && p.score === players[0].score);
const questionLabel = ({ round }) => (round.total > 1 ? `${round.title}, question ${round.asked}` : `Question ${round.asked}`);

function screen(s) {
  if (s.phase === 'intro') {
    const { round } = s;
    return [
      h('div', { class: 'tv-centre' },
        h('p', { class: 'tv-label' }, round.named ? `Round ${round.number} of ${round.total}` : s.title),
        bigName(round.title),
        round.questions > 0 && h('p', { class: 'tv-answer' }, plural(round.questions, 'question'))),
      corner('foot'),
    ];
  }
  if (s.phase === 'roundEnd') {
    const { text, top } = champions(s.players, 'roundScore', 'wins the round', 'Nobody scored');
    return [
      h('div', { class: 'tv-split' },
        h('div', {},
          h('p', { class: 'tv-label' }, `End of ${s.round.title}`),
          h('p', { class: 'tv-headline' }, text),
          top > 0 && h('p', { class: 'tv-answer' }, `with ${plural(top, 'point')}`)),
        scores(s.players, 8, { gained: true })),
      corner('foot'),
    ];
  }
  if (asking(s)) {
    return [
      h('div', { class: `tv-ask${s.hint ? ' hinted' : ''}` },
        h('p', { class: 'tv-label' }, questionLabel(s)),
        s.question ? questionText(s.question) : h('p', { class: 'tv-shout' }, 'Buzz now!'),
        s.hint && h('p', { class: 'tv-hint' }, h('strong', {}, 'Hint: '), s.hint)),
      corner(),
    ];
  }
  if (s.phase === 'locked') {
    return [
      h('div', { class: 'tv-split tv-buzzed' },
        h('div', {},
          h('div', { class: 'tv-first' }, avatar(s.winner), h('p', { class: 'tv-label' }, `First in ${seconds(s.winner.ms)}`)),
          bigName(s.winner.name),
          s.question && h('p', { class: 'tv-note' }, s.question)),
        h('ol', { id: 'leaderboard', class: 'scores' })),
      corner('foot'),
    ];
  }
  if (s.phase === 'result') {
    return [
      h('div', { class: 'tv-split' },
        h('div', {},
          h('p', { class: 'tv-label' }, s.winner ? 'Correct' : questionLabel(s)),
          h('p', { class: s.answer ? 'tv-outcome' : 'tv-headline' }, s.winner ? `${s.winner.name} gets the point` : 'Nobody got it'),
          s.answer && answerText(s.answer)),
        scores(s.players, 8)),
      corner('foot'),
    ];
  }
  if (s.phase === 'finished') {
    const { text, top } = champions(s.players, 'score', 'wins', 'That’s all, folks');
    return h('div', { class: 'tv-split' },
      h('div', {},
        h('p', { class: 'tv-label' }, s.title),
        h('p', { class: 'tv-headline' }, text),
        top > 0 && h('p', { class: 'tv-answer' }, `with ${plural(top, 'point')}`)),
      scores(s.players, 8));
  }
  return lobby(s);
}

const socket = connect(hello, {
  onMessage(msg) { if (msg.type === 'say') say(msg.id); },
  onGone() {
    hush();
    buzzers?.stop();
    celebrations.stop();
    document.title = 'Quiz TV';
  },
  onState(s) {
    if (last && (last.phase !== s.phase || last.asked !== s.asked)) hush();
    const look = s.phase === 'result' && !s.winner ? 'nobody' : s.phase;
    document.body.dataset.phase = look;
    document.body.dataset.theme = s.theme;
    document.title = s.title;
    region($('decor'), s.theme, () => decor(s.theme));
    region($('screen'), shownData(s), () => screen(s));
    // Drawn separately, so a late buzz does not replay the winner's entrance.
    if (s.phase === 'locked') region($('leaderboard'), s.leaderboard, () => buzzTimes(s.leaderboard));
    fitName();
    const everyone = asking(s) ? [...s.players].sort((a, b) => a.name.localeCompare(b.name)) : [];
    const size = crowdSize(everyone.length);
    $('crowd').hidden = !everyone.length;
    $('crowd').className = size >= 8 ? '' : 'faces-only';
    $('crowd').style.setProperty('--size', size);
    region($('crowd'), everyone.map(({ score, ...p }) => p), () => crowd(everyone));
    if (last && (last.phase !== s.phase || last.turn !== s.turn)) {
      buzzers?.stop();
      sounds[look === 'result' ? 'correct' : look]?.(s);
      if (look === 'result') celebrations.correct(s.theme);
      else if (look === 'finished' && winnersOf(s).length) celebrations.winner(s.theme);
      else celebrations.stop();
    }
    for (const p of s.players) buzzers?.prepare(p.buzzer); // so it plays the instant they buzz
    last = s;
    showSoundPrompt();
  },
});
keepAwake();
