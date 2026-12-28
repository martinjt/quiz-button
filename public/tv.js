import { $, codeFromPath, connect, h, joinUrl, keepAwake, plural, qr, region, seconds, withoutScheme } from '/common.js';

const code = codeFromPath();
const url = await joinUrl(code);
let last;

// ---- sound ----

const audio = window.AudioContext ? new AudioContext() : undefined;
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
  open: () => { tone(660, 0, 0.12, 'triangle', 0.3); tone(990, 0.1, 0.25, 'triangle', 0.3); },
  locked: () => { tone(196, 0, 0.55); tone(147, 0, 0.55); },
  correct: () => [523, 659, 784, 1047].forEach((f, i) => tone(f, i * 0.09, 0.3, 'triangle', 0.3)),
  nobody: () => { tone(220, 0, 0.25, 'triangle', 0.3); tone(165, 0.2, 0.45, 'triangle', 0.3); },
};
if (audio && audio.state !== 'running') {
  $('sound').hidden = false;
  audio.onstatechange = () => { $('sound').hidden = audio.state === 'running'; };
  addEventListener('pointerdown', () => audio.resume());
  addEventListener('keydown', () => audio.resume());
  setTimeout(() => { $('sound').hidden = true; }, 15_000);
}

// ---- pieces ----

// Sizes a name to fill the width whatever its length.
const bigName = (text) => h('p', { class: 'big-name', vars: { len: Math.max(5, [...text].length) } }, text);
const corner = () => h('aside', { class: 'corner' }, h('div', { class: 'qr' }, qr(url)), h('p', {}, 'Join in', h('strong', {}, code)));
const questionText = (text) => h('p', { class: `tv-question${text.length > 80 ? ' long' : ''}` }, text);

function scores(players, max) {
  const shown = players.slice(0, max);
  return h('ol', { class: 'scores' }, shown.map((p) =>
    h('li', { vars: { c: p.colour } }, h('span', { class: 'dot' }), h('span', { class: 'name' }, p.name), h('strong', {}, String(p.score)))));
}

function lobby(s) {
  const extra = s.players.length - 18;
  return h('div', { class: 'tv-lobby' },
    h('div', { class: 'lobby-text' },
      h('h1', {}, s.title),
      h('p', { class: 'lobby-how' }, 'Scan to get your button, or go to'),
      h('p', { class: 'lobby-url' }, withoutScheme(url)),
      h('ul', { class: 'chips' }, s.players.slice(0, 18).map((p) =>
        h('li', { class: p.connected ? '' : 'away', vars: { c: p.colour } }, p.name)),
      extra > 0 && h('li', { class: 'more' }, `and ${extra} more`)),
      !s.players.length && h('p', { class: 'lobby-how' }, 'Waiting for the first player.')),
    h('div', { class: 'qr' }, qr(url)));
}

function screen(s) {
  if (s.phase === 'open') {
    const out = s.players.filter((p) => p.lockedOut);
    return [
      h('div', { class: 'tv-centre' },
        h('p', { class: 'tv-label' }, `Question ${s.asked}`),
        s.question ? questionText(s.question) : h('p', { class: 'tv-shout' }, 'Buzz now!'),
        out.length > 0 && h('p', { class: 'tv-note' }, `Sitting out: ${out.map((p) => p.name).join(', ')}`)),
      corner(),
    ];
  }
  if (s.phase === 'locked') {
    return h('div', { class: 'tv-centre' },
      h('p', { class: 'tv-label' }, `First in ${seconds(s.winner.ms)}`),
      bigName(s.winner.name),
      s.question && h('p', { class: 'tv-note' }, s.question));
  }
  if (s.phase === 'result') {
    return [
      h('div', { class: 'tv-split' },
        h('div', {},
          h('p', { class: 'tv-label' }, s.winner ? 'Correct' : `Question ${s.asked}`),
          h('p', { class: 'tv-headline' }, s.winner ? `${s.winner.name} gets the point` : 'Nobody got it'),
          s.answer && h('p', { class: 'tv-answer' }, h('small', {}, 'Answer'), s.answer)),
        scores(s.players, 8)),
    ];
  }
  if (s.phase === 'finished') {
    const top = s.players[0]?.score ?? 0;
    const winners = top > 0 ? s.players.filter((p) => p.score === top) : [];
    return h('div', { class: 'tv-split' },
      h('div', {},
        h('p', { class: 'tv-label' }, s.title),
        h('p', { class: 'tv-headline' }, winners.length === 0 ? 'That’s all, folks'
          : winners.length > 3 ? `${winners.length}-way tie!`
          : `${winners.map((p) => p.name).join(' and ')} ${winners.length > 1 ? 'tie' : 'wins'}!`),
        winners.length > 0 && h('p', { class: 'tv-answer' }, `with ${plural(top, 'point')}`)),
      scores(s.players, 8));
  }
  return lobby(s);
}

connect({ role: 'tv', code }, {
  onState(s) {
    const look = s.phase === 'result' && !s.winner ? 'nobody' : s.phase;
    document.body.dataset.phase = look;
    document.title = s.title;
    region($('screen'), { ...s, code: undefined }, () => screen(s));
    if (last && (last.phase !== s.phase || last.round !== s.round)) sounds[look === 'result' ? 'correct' : look]?.();
    last = s;
  },
});
keepAwake();
