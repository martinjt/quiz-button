import { buzzerById } from './buzzers.js';
import { $, appUrl, avatar, codeFromPath, connect, deleteQuiz, forgetQuiz, h, joinUrl, keepAwake, plural, qr, region, rememberQuiz, seconds, showError, withoutScheme } from './common.js';
import { parseQuestions } from './questions.js';
import { THEMES } from './themes.js';

const MAX_QUESTIONS = 200; // the server's limit for one quiz

const code = codeFromPath();
const hostKey = location.hash.slice(1);
const socket = connect({ role: 'host', code, key: hostKey }, {
  onState: render,
  onMessage,
  onGone({ ended }) {
    player.pause();
    if (ended) forgetQuiz({ code, hostKey });
  },
});
const act = (type, extra) => () => socket.send({ type, ...extra });
const button = (style, label, onclick, extra) => h('button', { class: `btn ${style}`, type: 'button', onclick, ...extra }, label);

const allQuestions = (s) => s.rounds.flatMap((r) => r.questions);

const busy = (s) => ['reading', 'open', 'locked'].includes(s.phase);

function stage(s) {
  const connected = s.players.filter((p) => p.connected).length;
  const playing = s.rounds.find((r) => r.id === s.roundId);
  const nextRound = s.rounds.find((r) => r.id === s.nextRoundId);
  const many = s.rounds.length > 1;
  const next = playing.questions.find((q) => !q.asked);
  const listDone = playing.questions.length > 0 && !next;
  const upNext = next
    ? [h('p', { class: 'kicker' }, `Up next: ${playing.questions.indexOf(next) + 1} of ${playing.questions.length}`), h('p', { class: 'stage-question' }, next.text), next.answer && h('p', { class: 'answer' }, `Answer: ${next.answer}`), next.hint && h('p', { class: 'answer' }, `Hint: ${next.hint}`)]
    : [h('p', { class: 'stage-question' }, !listDone ? 'Read out a question, then start the buzzers.'
      : many ? 'That was the last question in this round.'
      : 'That was the last question on your list. Finish the quiz, or read out one more.')];
  const question = [
    h('p', { class: 'kicker' }, many ? `${s.round.title}, question ${s.round.asked}` : `Question ${s.round.asked}`),
    s.question && h('p', { class: 'stage-question' }, s.question),
    s.answer && h('p', { class: 'answer' }, `Answer: ${s.answer}`),
    s.hint && h('p', { class: 'answer' }, `${s.hinted ? 'Hint, now showing' : 'Hint'}: ${s.hint}`),
  ];
  const startButton = (style, label) => button(style, label, act('start'), { disabled: !connected });
  const waiting = !connected && h('p', { class: 'hint' }, 'Waiting for someone to join.');
  const describe = (r) => [
    h('p', { class: 'kicker' }, `Round ${s.rounds.indexOf(r) + 1} of ${s.rounds.length}`),
    h('p', { class: 'stage-question' }, r.name || r.title),
    h('p', { class: 'answer' }, r.questions.length ? plural(r.questions.length, 'question') : 'No written questions, so read out your own.'),
  ];
  const startRound = (r) => button('yellow', `Start ${r.name ? `round ${s.rounds.indexOf(r) + 1}` : r.title.toLowerCase()}`, act('startRound', { id: r.id }), { disabled: !connected });

  const canRead = s.voice.choice && s.question && s.voice.tv !== 'none';
  const again = canRead && button('white', 'Read it out again', act('replay'));

  switch (s.phase) {
    case 'reading':
      return [
        h('h2', {}, 'Reading the question out'), ...question,
        h('p', { class: 'hint' }, 'The buzzers open when the TV has finished.'),
        h('div', { class: 'row' }, button('yellow', 'Open the buzzers now', act('openBuzzers')), button('quiet', 'End question', act('close'))),
      ];
    case 'open':
      return [
        h('h2', {}, 'Buzzers are live'), ...question,
        h('div', { class: 'row' }, s.hint && !s.hinted && button('white', 'Show hint', act('hint')), again, button('white', 'Nobody knows it', act('close'))),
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
    case 'intro':
      return [
        h('h2', {}, s.round.title), h('p', { class: 'hint' }, 'The TV is introducing this round.'), ...upNext,
        h('div', { class: 'row big' }, startButton('yellow', 'Start question')), waiting,
      ];
    case 'roundEnd':
      return [
        h('h2', {}, `${s.round.title} is over`),
        h('p', { class: 'hint' }, 'The TV is showing the scores for the round.'),
        ...(nextRound ? describe(nextRound) : [h('p', { class: 'stage-question' }, 'That was the last round.')]),
        h('div', { class: 'row big' }, nextRound ? startRound(nextRound) : button('yellow', 'Finish the quiz', act('finish'))),
        nextRound && h('div', { class: 'row' }, button('quiet', 'Finish the quiz now', act('finish'))),
        waiting,
      ];
    default:
      if (s.phase === 'lobby' && many) {
        return [
          h('h2', {}, `${plural(connected, 'player')} ready`), ...describe(nextRound),
          h('div', { class: 'row big' }, startRound(nextRound)), waiting,
        ];
      }
      return [
        h('h2', {}, s.phase === 'lobby' ? `${plural(connected, 'player')} ready` : s.winner ? `${s.winner.name} gets a point` : 'Nobody got it'),
        ...upNext,
        h('div', { class: 'row big' }, many && listDone
          ? button('yellow', 'Finish round', act('finishRound'))
          : startButton('yellow', s.asked ? 'Start next question' : 'Start question')),
        s.phase === 'result' && h('div', { class: 'row' },
          many && listDone && startButton('quiet', 'Read out one more'),
          many && !listDone && button('quiet', 'Finish round', act('finishRound')),
          !many && button('quiet', 'Finish the quiz', act('finish'))),
        waiting,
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
    h('span', { class: 'name' }, q.text, q.answer && h('small', {}, q.answer), q.hint && h('small', {}, `Hint: ${q.hint}`), h('small', { id: `note-${q.id}`, class: 'audio-note' })),
    h('span', { id: `audio-${q.id}`, class: 'audio' }),
    button('step wide', q.asked ? 'Ask again' : 'Start', act('start', { id: q.id }), { disabled: !canStart, 'aria-label': `Start: ${q.text}` }),
    button('step', '×', act('removeQuestion', { id: q.id }), { 'aria-label': `Delete: ${q.text}` }));
}

const isPlaying = (s, round) => s.rounds.length > 1 && round.id === s.roundId && s.phase !== 'lobby' && s.phase !== 'finished';

function roundBlock(s, round, canStart) {
  const many = s.rounds.length > 1;
  const playing = isPlaying(s, round);
  const count = round.questions.length;
  const list = count > 0 && h('ol', { class: 'list' }, round.questions.map((q, i) => questionRow(q, i, canStart)));
  if (!many && !round.name) return list;
  const rename = () => {
    const name = prompt('Round name', round.name);
    if (name !== null) act('renameRound', { id: round.id, name })();
  };
  const remove = () => {
    if (!count || confirm(`Remove ${round.title} and its ${plural(count, 'question')}?`)) act('removeRound', { id: round.id })();
  };
  return h('div', many ? { id: `round-${round.id}`, role: 'tabpanel', 'aria-labelledby': `tab-${round.id}` } : {},
    h('div', { class: 'round-head' },
      h('h3', {}, round.title, playing && h('span', { class: 'badge' }, 'Playing'), h('small', {}, `Round ${s.rounds.indexOf(round) + 1}, ${count ? plural(count, 'question') : 'no written questions'}`)),
      button('step wide', 'Rename', rename, { 'aria-label': `Rename ${round.title}` }),
      many && button('step wide', round.asked ? 'Play again' : 'Start', act('startRound', { id: round.id }), { disabled: !canStart, 'aria-label': `Start round: ${round.title}` }),
      many && button('step', '×', remove, { disabled: playing, 'aria-label': `Remove ${round.title}` })),
    list);
}

// ---- a tab for each round ----

let rounds = [];
let openRound; // the id of the round whose tab is open, which is where new questions go
let lastPlayed;
let wanted; // finds the round to open once the server has added it

function roundTab(s, round) {
  return h('button', { class: 'tab', type: 'button', role: 'tab', id: `tab-${round.id}`, 'aria-controls': `round-${round.id}`, onclick: () => showRound(round.id) },
    h('span', {}, round.title), isPlaying(s, round) && h('span', { class: 'badge' }, 'Playing'));
}

function showRound(id) {
  if (id !== openRound) $('questions').scrollTop = 0;
  openRound = id;
  for (const r of rounds) {
    const open = r.id === id;
    const tab = $(`tab-${r.id}`);
    if (!tab) continue; // just one round, so no tabs
    tab.setAttribute('aria-selected', open);
    tab.tabIndex = open ? 0 : -1;
    $(`round-${r.id}`).hidden = !open;
  }
  $('target').textContent = rounds.find((r) => r.id === id).title;
}

function chooseRound(s) {
  const added = wanted && s.rounds.find(wanted);
  const played = s.rounds.find((r) => isPlaying(s, r))?.id;
  const moved = played && played !== lastPlayed;
  const writing = $('q').value || $('a').value || $('hint').value || $('list').value;
  lastPlayed = played;
  if (added) {
    wanted = undefined;
    return added.id;
  }
  // Follow the quiz, unless that would send a half-written question to another round.
  if (!openRound || (moved && !writing)) return s.roundId;
  if (s.rounds.some((r) => r.id === openRound)) return openRound;
  const was = rounds.findIndex((r) => r.id === openRound); // it has been removed, so open its neighbour
  return (s.rounds[was] ?? s.rounds.at(-1)).id;
}

$('round-tabs').addEventListener('keydown', (e) => {
  const at = rounds.findIndex((r) => r.id === openRound);
  const to = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: -1 }[e.key];
  if (to === undefined) return;
  e.preventDefault();
  showRound(rounds.at(to % rounds.length).id);
  $(`tab-${openRound}`).focus();
});

let loaded; // how many questions the quiz has

function render(s) {
  const total = allQuestions(s).length;
  // Also covers a link opened on another device.
  if (loaded === undefined) rememberQuiz({ code, hostKey, title: s.title });
  if (loaded === undefined && total) $('import').open = $('assistant').open = false;
  $('assistant-panel').hidden = !s.assistant;
  document.body.dataset.phase = s.phase === 'result' && !s.winner ? 'nobody' : s.phase;
  document.title = `${s.title}: quiz master`;
  $('title').textContent = s.title;
  $('code').textContent = s.code;
  const connected = s.players.filter((p) => p.connected).length;
  region($('stage'), [s.phase, s.turn, s.asked, s.winner, s.question, s.answer, s.hint, s.hinted, connected, s.round, s.rounds, s.nextRoundId, s.voice.choice, s.voice.tv], () => stage(s));
  // Apart from the stage, so a late buzz never redraws a button being pressed.
  $('buzz-panel').hidden = !s.leaderboard.length;
  region($('buzz-list'), s.leaderboard, () => s.leaderboard.map((b, i) => h('li', {},
    h('span', { class: 'number' }, String(i + 1)), avatar(b),
    h('span', { class: 'name' }, b.name), h('strong', { class: 'buzz-time' }, seconds(b.ms)))));
  $('count').textContent = s.players.length || '';
  region($('players'), s.players, () => s.players.length
    ? h('ul', { class: 'list' }, s.players.map(playerRow))
    : h('p', { class: 'hint' }, 'Nobody has joined yet. Put the TV view up so people can scan the code.'));
  const canStart = connected > 0 && !busy(s);
  const many = s.rounds.length > 1;
  $('round-tabs').hidden = $('add-to').hidden = !many;
  region($('round-tabs'), s.rounds.map((r) => [r.id, r.title, isPlaying(s, r)]), () => many && s.rounds.map((r) => roundTab(s, r)));
  region($('questions'), [s.rounds, s.roundId, s.phase, canStart], () => s.rounds.map((r) => roundBlock(s, r, canStart)));
  const opening = chooseRound(s);
  rounds = s.rounds;
  showRound(opening);
  region($('clear'), [s.rounds.length, total, s.phase], () =>
    total > 0 && h('div', { class: 'row' }, button('white', 'Remove all questions', () => {
      const what = s.rounds.length > 1 ? `all ${s.rounds.length} rounds and their questions` : `all ${total} questions`;
      if (confirm(`Remove ${what}?`)) act('clearQuestions')();
    }, { disabled: busy(s) })));
  loaded = total;
  questions = allQuestions(s);
  if (document.activeElement !== $('theme')) $('theme').value = s.theme;
  // With a question voice on, its own panel says this.
  $('sound-warning').hidden = s.voice.tv !== 'blocked' || Boolean(s.voice.choice);
  renderVoice(s.voice);
  renderAudio();
}

$('add-round').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!socket.send({ type: 'addRound', name: $('round-name').value })) return;
  // Someone who has just added a round wants to fill it.
  const known = new Set(rounds.map((r) => r.id));
  wanted = (r) => !known.has(r.id);
  e.target.reset();
});

$('add').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!socket.send({ type: 'addQuestion', text: $('q').value, answer: $('a').value, hint: $('hint').value, roundId: openRound })) return;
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

const ticks = () => [...$('voice-list').querySelectorAll('input')];
function noteTicks() {
  const ticked = ticks().filter((box) => box.checked).length;
  $('voice-from-note').textContent = !ticked ? 'Using all of them. Tick some to use only those.'
    : ticked === 1 ? 'Only one is ticked, so it reads every question.'
    : `Using the ${ticked} you have ticked.`;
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
  $('voice-from').hidden = !voicesReady || voice.choice?.id !== 'random';
  if (voicesReady) {
    if (!$('voice-list').contains(document.activeElement)) {
      for (const box of ticks()) box.checked = Boolean(voice.choice?.from?.includes(box.value));
    }
    noteTicks();
    const { id = '', delivery = 'quizmaster', pace = 'normal' } = voice.choice ?? {};
    [id, delivery, pace].forEach((value, i) => { if (document.activeElement !== picks[i]) picks[i].value = value; });
  }
  warnVoice();
}

function onMessage(msg) {
  if (msg.type === 'chat') return renderChat(msg.chat);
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
  if (chosen && chosen !== 'random' && !list.some((v) => v.id === chosen)) list.unshift({ id: chosen, label: 'Current voice' });
  fill($('voice'), list, [
    h('option', { value: '' }, 'Off'),
    h('option', { value: 'random' }, 'Random for each question'),
  ]);
  $('voice-list').replaceChildren(...msg.voices.map((v) => h('label', {},
    h('input', { type: 'checkbox', value: v.id, onchange: sendVoice }), list.find((o) => o.id === v.id).label)));
  fill($('delivery'), msg.deliveries);
  fill($('pace'), msg.paces);
  $('voice').disabled = false;
  voicesReady = true;
  renderVoice(voice);
}

function sendVoice() {
  const [id, delivery, pace] = picks.map((p) => p.value);
  const from = ticks().filter((box) => box.checked).map((box) => box.value);
  noteTicks();
  socket.send({ type: 'voice', choice: id ? { id, delivery, pace, from } : null });
}
for (const select of picks) select.addEventListener('change', sendVoice);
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

// ---- the quiz assistant ----

function renderChat({ turns, status }) {
  const log = $('chat');
  // Leaves the page where it is for anyone reading back.
  const atEnd = log.scrollTop + log.clientHeight >= log.scrollHeight - 40;
  log.hidden = !turns.length;
  $('chat-hint').hidden = turns.length > 0;
  region(log, turns, () => turns.flatMap((t) => [
    h('p', { class: 'said' }, t.text),
    t.reply && h('p', { class: 'reply' }, t.reply),
    t.error && h('p', { class: 'reply failed' }, t.error),
    t.changes && h('p', { class: 'did' }, t.changes),
  ]));
  if (atEnd) log.scrollTop = log.scrollHeight;
  const busy = status !== null;
  $('chat-status').hidden = $('ask-stop').hidden = !busy;
  $('chat-status').textContent = status ?? '';
  $('ask-button').disabled = busy;
}

$('ask').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = $('request').value.trim();
  if (!text || $('ask-button').disabled) return;
  if (!socket.send({ type: 'askAgent', text })) return showError(e.target, 'Not connected. Try again in a moment.');
  showError(e.target);
  $('ask-button').disabled = true; // until the server says it has finished
  $('chat').scrollTop = $('chat').scrollHeight;
  e.target.reset();
});
$('request').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
  e.preventDefault();
  $('ask').requestSubmit();
});
$('ask-stop').addEventListener('click', act('stopAgent'));

// ---- loading a list ----

function addList(questions) {
  const form = $('import-form');
  const room = MAX_QUESTIONS - (loaded ?? 0);
  if (!questions.length) return showError(form, 'No questions were found in that.');
  if (questions.length > room) {
    return showError(form, `A quiz holds ${MAX_QUESTIONS} questions. That list has ${questions.length} and there is room for ${room}.`);
  }
  if (!socket.send({ type: 'addQuestions', questions, roundId: openRound })) return showError(form, 'Not connected. Try again in a moment.');
  const heading = questions[0].round?.toLowerCase();
  if (heading) wanted = (r) => r.title.toLowerCase() === heading;
  showError(form);
  $('list').value = '';
  countList();
  $('import').open = false;
}

function countList() {
  const found = parseQuestions($('list').value);
  const rounds = new Set(found.map((q) => q.round?.toLowerCase()).filter(Boolean)).size;
  $('import-button').disabled = !found.length;
  $('import-button').textContent = !found.length ? 'Add questions'
    : `Add ${plural(found.length, 'question')}${rounds ? ` in ${plural(rounds, 'round')}` : ''}`;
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

$('delete').addEventListener('click', async () => {
  const { ok, error } = await deleteQuiz({ code, hostKey, title: $('title').textContent });
  if (ok) location.replace(appUrl);
  else showError($('delete-panel'), error);
});

joinUrl(code).then((url) => {
  $('join-url').textContent = withoutScheme(url);
  $('qr').append(qr(url));
  $('local-warning').hidden = !/^https?:\/\/(localhost|127\.|\[::1\])/.test(url);
});
keepAwake();
