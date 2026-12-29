import { buzzerById } from './buzzers.js';
import { $, appUrl, avatar, codeFromPath, connect, h, joinUrl, keepAwake, plural, qr, region, seconds, showError, withoutScheme } from './common.js';
import { parseQuestions } from './questions.js';
import { THEMES } from './themes.js';

const MAX_QUESTIONS = 200; // the server's limit for one quiz

const code = codeFromPath();
const socket = connect({ role: 'host', code, key: location.hash.slice(1) }, { onState: render, onMessage });
const act = (type, extra) => () => socket.send({ type, ...extra });
const button = (style, label, onclick, extra) => h('button', { class: `btn ${style}`, type: 'button', onclick, ...extra }, label);

function stage(s) {
  const connected = s.players.filter((p) => p.connected).length;
  const next = s.questions.find((q) => !q.asked);
  const startLabel = s.asked ? 'Start next question' : 'Start question';
  const upNext = next
    ? [h('p', { class: 'kicker' }, `Up next: ${s.questions.indexOf(next) + 1} of ${s.questions.length}`), h('p', { class: 'stage-question' }, next.text), next.answer && h('p', { class: 'answer' }, `Answer: ${next.answer}`)]
    : [h('p', { class: 'stage-question' }, s.questions.length ? 'That was the last question on your list. Finish the quiz, or read out one more.' : 'Read out a question, then start the buzzers.')];
  const question = [
    h('p', { class: 'kicker' }, `Question ${s.asked}`),
    s.question && h('p', { class: 'stage-question' }, s.question),
    s.answer && h('p', { class: 'answer' }, `Answer: ${s.answer}`),
  ];

  const canRead = s.voice.choice && s.question && s.voice.tv !== 'none';
  const again = canRead && button('white', 'Read it out again', act('replay'));

  switch (s.phase) {
    case 'open':
      return [
        h('h2', {}, 'Buzzers are live'), ...question,
        h('div', { class: 'row' }, again, button('white', 'Nobody knows it', act('close'))),
      ];
    case 'locked':
      return [
        h('h2', {}, `${s.winner.name} buzzed first`), h('p', { class: 'time' }, seconds(s.winner.ms)), ...question,
        h('div', { class: 'row big' }, button('green', 'Correct', act('correct')), button('red', 'Wrong', act('wrong'))),
        h('p', { class: 'hint' }, 'Wrong reopens the buzzers for everyone else.'),
        h('div', { class: 'row' }, again, button('quiet', 'End question', act('close'))),
      ];
    case 'finished': {
      return [
        h('h2', {}, 'The quiz is over'), h('p', { class: 'stage-question' }, 'The TV is showing the final scores.'),
        h('div', { class: 'row' }, button('yellow', 'Play again with scores at zero', act('restart'))),
      ];
    }
    default:
      return [
        h('h2', {}, s.phase === 'lobby' ? `${plural(connected, 'player')} ready` : s.winner ? `${s.winner.name} gets a point` : 'Nobody got it'),
        ...upNext,
        h('div', { class: 'row big' }, button('yellow', startLabel, act('start'), { disabled: !connected })),
        s.phase === 'result' && h('div', { class: 'row' }, button('quiet', 'Finish the quiz', act('finish'))),
        !connected && h('p', { class: 'hint' }, 'Waiting for someone to join.'),
      ];
  }
}

function playerRow(p) {
  return h('li', { class: p.connected ? '' : 'away', vars: { c: p.colour } },
    avatar(p),
    h('span', { class: 'name' }, p.name, p.buzzer && h('small', {}, buzzerById(p.buzzer).name), !p.connected && h('small', {}, 'offline'), p.lockedOut && h('small', {}, 'sitting out')),
    button('step', '−', act('score', { id: p.id, delta: -1 }), { 'aria-label': `Take a point from ${p.name}` }),
    h('strong', {}, String(p.score)),
    button('step', '+', act('score', { id: p.id, delta: 1 }), { 'aria-label': `Give ${p.name} a point` }),
    button('step', '×', () => { if (confirm(`Remove ${p.name} from the quiz?`)) act('removePlayer', { id: p.id })(); }, { 'aria-label': `Remove ${p.name}` }));
}

function questionRow(q, i, canStart) {
  return h('li', { class: q.asked ? 'asked' : '' },
    h('span', { class: 'number' }, String(i + 1)),
    h('span', { class: 'name' }, q.text, q.answer && h('small', {}, q.answer), h('small', { id: `note-${q.id}`, class: 'audio-note' })),
    h('span', { id: `audio-${q.id}`, class: 'audio' }),
    button('step wide', q.asked ? 'Ask again' : 'Start', act('start', { id: q.id }), { disabled: !canStart, 'aria-label': `Start: ${q.text}` }),
    button('step', '×', act('removeQuestion', { id: q.id }), { 'aria-label': `Delete: ${q.text}` }));
}

let loaded; // how many questions the quiz has

function render(s) {
  if (loaded === undefined && s.questions.length) $('import').open = false;
  document.body.dataset.phase = s.phase === 'result' && !s.winner ? 'nobody' : s.phase;
  document.title = `${s.title}: quiz master`;
  $('title').textContent = s.title;
  $('code').textContent = s.code;
  const connected = s.players.filter((p) => p.connected).length;
  const next = s.questions.find((q) => !q.asked);
  region($('stage'), [s.phase, s.round, s.asked, s.winner, s.question, s.answer, connected, next, s.questions.length, s.voice.choice, s.voice.tv], () => stage(s));
  $('count').textContent = s.players.length || '';
  region($('players'), s.players, () => s.players.length
    ? h('ul', { class: 'list' }, s.players.map(playerRow))
    : h('p', { class: 'hint' }, 'Nobody has joined yet. Put the TV view up so people can scan the code.'));
  const canStart = connected > 0 && s.phase !== 'open' && s.phase !== 'locked';
  region($('questions'), [s.questions, canStart], () => s.questions.length
    ? [
      h('ol', { class: 'list' }, s.questions.map((q, i) => questionRow(q, i, canStart))),
      h('div', { class: 'row' }, button('white', 'Remove all questions', () => {
        if (confirm(`Remove all ${s.questions.length} questions?`)) act('clearQuestions')();
      })),
    ] : undefined);
  loaded = s.questions.length;
  questions = s.questions;
  if (document.activeElement !== $('theme')) $('theme').value = s.theme;
  // With a question voice on, its own panel says this.
  $('sound-warning').hidden = s.voice.tv !== 'blocked' || Boolean(s.voice.choice);
  renderVoice(s.voice);
  renderAudio();
}

$('add').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!socket.send({ type: 'addQuestion', text: $('q').value, answer: $('a').value })) return;
  e.target.reset();
  $('q').focus();
});

// ---- question voice ----

const picks = ['voice', 'delivery', 'pace'].map($);
let voicesAsked = false;
let voicesReady = false;
let voice;

function fill(select, options, first = []) {
  select.replaceChildren(...first, ...options.map((o) => h('option', { value: o.id }, o.label)));
}

function warnVoice() {
  const text = voice.error
    || (!voice.choice ? ''
      : voice.tv === 'none' ? 'No TV view is open yet, so there is nowhere to read questions out.'
      : voice.tv === 'blocked' ? 'The TV view has its sound blocked. Click anywhere on it once to turn sound on.' : '');
  $('voice-warning').textContent = text;
  $('voice-warning').hidden = !text;
}

function renderVoice(next) {
  voice = next;
  $('voice-off').hidden = voice.available;
  $('voice-controls').hidden = !voice.available;
  if (!voice.available) return;
  if (!voicesAsked) {
    voicesAsked = true;
    $('voice').disabled = true;
    socket.send({ type: 'voices' });
  }
  $('voice-style').hidden = $('sample').hidden = !voice.choice;
  if (voicesReady) {
    const { id = '', delivery = 'quizmaster', pace = 'normal' } = voice.choice ?? {};
    [id, delivery, pace].forEach((value, i) => { if (document.activeElement !== picks[i]) picks[i].value = value; });
  }
  warnVoice();
}

function onMessage(msg) {
  if (msg.type === 'audio') {
    voice.audio = msg.audio;
    voice.error = msg.audio?.error ?? '';
    warnVoice();
    renderAudio();
    return;
  }
  if (msg.type === 'sample') {
    $('sample').disabled = false;
    if (msg.id) play(msg.id);
  }
  if (msg.type !== 'voices') return;
  if (msg.error) {
    voicesAsked = false; // asks again on the next update
    voice.error = msg.error;
    warnVoice();
    return;
  }
  const list = msg.voices.map((v) => ({ id: v.id, label: v.about ? `${v.name} (${v.about})` : v.name }));
  const chosen = voice.choice?.id;
  if (chosen && !list.some((v) => v.id === chosen)) list.unshift({ id: chosen, label: 'Current voice' });
  fill($('voice'), list, [h('option', { value: '' }, 'Off')]);
  fill($('delivery'), msg.deliveries);
  fill($('pace'), msg.paces);
  $('voice').disabled = false;
  voicesReady = true;
  renderVoice(voice);
}

for (const select of picks) {
  select.addEventListener('change', () => {
    const [id, delivery, pace] = picks.map((p) => p.value);
    socket.send({ type: 'voice', choice: id ? { id, delivery, pace } : null });
  });
}
$('sample').addEventListener('click', () => {
  $('sample').disabled = socket.send({ type: 'sample' });
});

// ---- audio for each question ----

let questions = [];
const player = new Audio();
let playing; // the id of the clip being heard on this page

function play(id) {
  player.pause();
  playing = id;
  if (id) {
    player.src = `${appUrl}audio/${id}.mp3`;
    player.play().catch(() => { if (playing === id) play(); });
  }
  renderAudio();
}
player.addEventListener('ended', () => play());

// Only touches what changed, so the list stays put while a batch is being made.
function renderAudio() {
  const audio = voice?.audio;
  region($('audio-bar'), [audio?.job, audio && questions.map((q) => Boolean(audio.clips[q.id]?.id)), voice?.available, questions.length], audioBar);
  for (const q of questions) {
    const clip = audio?.clips[q.id];
    region($(`note-${q.id}`), clip, () => clip && (clip.making ? 'Making audio…'
      : clip.error ? h('span', { class: 'failed' }, clip.id ? `Kept the old audio. ${clip.error}` : `No audio. ${clip.error}`)
      : clip.id ? undefined : 'No audio yet'));
    region($(`audio-${q.id}`), [clip, Boolean(clip?.id) && playing === clip.id], () => clip && [
      clip.id && (playing === clip.id
        ? button('step', '■', () => play(), { 'aria-label': `Stop: ${q.text}`, title: 'Stop' })
        : button('step', '▶\uFE0E', () => play(clip.id), { 'aria-label': `Listen here: ${q.text}`, title: 'Listen here' })),
      button('step', clip.id ? '↻' : '+♪', act('makeAudio', { id: q.id }), {
        disabled: clip.making,
        'aria-label': `${clip.id ? 'Make new audio' : 'Make audio'}: ${q.text}`,
        title: clip.id ? 'Make new audio' : 'Make audio',
      }),
    ]);
  }
}

function audioBar() {
  if (!questions.length || !voice?.available) return undefined;
  const { audio } = voice;
  if (!audio) return h('p', { class: 'hint' }, 'Pick a question voice to make audio for these.');
  if (audio.job) {
    const { done, total, stopping } = audio.job;
    return [
      h('p', {}, stopping ? 'Stopping…' : `Making audio: ${done} of ${total} done`),
      h('progress', { value: done, max: total, 'aria-label': 'Audio made' }),
      button('white', 'Stop', act('stopAudio'), { disabled: stopping }),
    ];
  }
  const missing = questions.filter((q) => !audio.clips[q.id]?.id).length;
  const have = questions.length - missing;
  return [
    h('p', {}, missing ? `${have} of ${plural(questions.length, 'question')} ${have === 1 ? 'has' : 'have'} audio` : 'Every question has audio'),
    missing > 0 && button('yellow', have ? `Make the missing ${missing}` : 'Make all audio', act('makeAllAudio')),
    have > 0 && button('white', 'Remake all', () => {
      const characters = questions.reduce((sum, q) => sum + q.text.length, 0).toLocaleString();
      if (confirm(`Make new audio for all ${plural(questions.length, 'question')}? This replaces what you have and uses about ${characters} characters of your ElevenLabs allowance.`)) {
        act('makeAllAudio', { fresh: true })();
      }
    }),
  ];
}

// ---- loading a list ----

function addList(questions) {
  const form = $('import-form');
  const room = MAX_QUESTIONS - (loaded ?? 0);
  if (!questions.length) return showError(form, 'No questions were found in that.');
  if (questions.length > room) {
    return showError(form, `A quiz holds ${MAX_QUESTIONS} questions. That list has ${questions.length} and there is room for ${room}.`);
  }
  if (!socket.send({ type: 'addQuestions', questions })) return showError(form, 'Not connected. Try again in a moment.');
  showError(form);
  $('list').value = '';
  countList();
  $('import').open = false;
}

function countList() {
  const found = parseQuestions($('list').value).length;
  $('import-button').disabled = !found;
  $('import-button').textContent = found ? `Add ${plural(found, 'question')}` : 'Add questions';
}

$('list').addEventListener('input', countList);
$('import-form').addEventListener('submit', (e) => {
  e.preventDefault();
  addList(parseQuestions($('list').value));
});
$('file').addEventListener('change', async (e) => {
  const [file] = e.target.files;
  e.target.value = '';
  if (!file) return;
  if (file.size > 1_000_000) return showError($('import-form'), 'That file is too large to be a list of questions. Save it as CSV or plain text.');
  const text = await file.text();
  // A null byte means a binary file, such as a spreadsheet saved as .xlsx.
  if (text.includes('\0')) return showError($('import-form'), 'That file is not plain text. Save it as CSV and try again.');
  addList(parseQuestions(text, { csv: /\.csv$/i.test(file.name) }));
});

// ---- getting it onto the TV ----

$('theme').append(...Object.entries(THEMES).map(([id, label]) => h('option', { value: id }, label)));
$('theme').addEventListener('change', () => socket.send({ type: 'theme', theme: $('theme').value }));

const tvUrl = `${appUrl}tv/${code}`;
$('open-tv').href = tvUrl;
if (window.PresentationRequest && window.isSecureContext) {
  const request = new PresentationRequest([tvUrl]);
  navigator.presentation.defaultRequest = request; // so Chrome's own Cast menu picks it up too
  $('cast').addEventListener('click', async () => {
    try {
      await request.start();
    } catch (error) {
      if (error.name === 'NotAllowedError' || error.name === 'AbortError') return; // closed the picker
      $('cast-help').textContent = error.name === 'NotFoundError'
        ? 'No Chromecast was found. Check it is on the same wifi, or open the TV view and cast that tab.'
        : 'Casting did not start. Open the TV view and choose Cast from Chrome’s menu instead.';
    }
  });
} else {
  $('cast').hidden = true;
  $('cast-help').textContent = window.isSecureContext
    ? 'To use a Chromecast, open the TV view in Chrome on a computer and choose Cast from its menu.'
    : 'To use a Chromecast, open the TV view in Chrome and choose Cast from its menu. The one-tap Cast button needs an https address.';
}

joinUrl(code).then((url) => {
  $('join-url').textContent = withoutScheme(url);
  $('qr').append(qr(url));
  $('local-warning').hidden = !/^https?:\/\/(localhost|127\.|\[::1\])/.test(url);
});
keepAwake();
