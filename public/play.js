import { AVATARS } from './avatars.js';
import { BUZZERS, buzzerById, createBuzzerPlayer } from './buzzers.js';
import { createCelebrations } from './celebrate.js';
import { $, appUrl, avatar, codeFromPath, connect, h, keepAwake, ordinal, plural, post, region, seconds, showError } from './common.js';

const code = codeFromPath();
const buzzer = $('buzzer');
const celebrations = createCelebrations($('celebrate'), { pieces: 28 });
let state;
let pressedTurn = 0; // the turn this phone last buzzed in

const remembered = () => { try { return localStorage.getItem('name') ?? ''; } catch { return ''; } };
const remember = (name) => { try { localStorage.setItem('name', name); } catch { /* private mode */ } };
$('name').value = remembered();

// ---- picture ----

let pendingPicture; // chosen on the join form, sent once we are in

function toast(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  setTimeout(() => { $('toast').hidden = true; }, 5000);
}

// Crops to a square and shrinks. Redrawing also drops the location and other
// details a phone stores inside its photos.
async function shrink(file) {
  const image = await createImageBitmap(file);
  const side = Math.min(image.width, image.height);
  const canvas = h('canvas', { width: 384, height: 384 });
  const context = canvas.getContext('2d');
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, (image.width - side) / 2, (image.height - side) / 2, side, side, 0, 0, 384, 384);
  image.close();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.8));
  return { canvas, blob };
}

// Sends a picture: { photo: Blob } or { avatar: name }.
async function sendPicture({ photo, avatar: picked }) {
  try {
    const res = await fetch(`${appUrl}api/quizzes/${code}/${photo ? 'photo' : 'avatar'}`, {
      method: 'POST',
      headers: { 'content-type': photo ? 'image/jpeg' : 'application/json' },
      body: photo ?? JSON.stringify({ avatar: picked }),
    });
    if (!res.ok) toast((await res.json()).error);
  } catch {
    toast('Your picture did not send. Check your connection and try again.');
  }
}

// Once we are in, a picture is sent straight away. Before that it waits, and
// the join form shows `preview`.
function choose(picture, preview) {
  $('picture').close();
  if (state?.me) {
    sendPicture(picture);
    return;
  }
  pendingPicture = picture;
  $('join-avatar').replaceChildren(h('span', { class: 'avatar' }, preview));
  $('join-picture').textContent = 'Change picture';
}

$('photo').addEventListener('change', async () => {
  const [file] = $('photo').files;
  $('photo').value = ''; // so picking the same photo again still counts
  if (!file) return;
  $('picture').close();
  let photo;
  try {
    photo = await shrink(file);
  } catch {
    toast('That photo could not be opened. Try taking another.');
    return;
  }
  choose({ photo: photo.blob }, photo.canvas);
});

const avatarImage = (name) => h('img', { src: `${appUrl}avatars/${name}.svg`, alt: '' });
function openPicture() {
  const current = state?.me ? state.me.avatar : pendingPicture?.avatar;
  $('avatars').replaceChildren(...AVATARS.map((name) => h('button', {
    type: 'button', class: 'avatar', vars: { c: state?.me?.colour ?? '#fff' },
    'aria-label': name, 'aria-pressed': String(name === current),
    onclick: () => choose({ avatar: name }, avatarImage(name)),
  }, avatarImage(name))));
  $('picture').showModal();
}
$('join-picture').addEventListener('click', openPicture);
$('me-picture').addEventListener('click', openPicture);
$('picture-cancel').addEventListener('click', () => $('picture').close());

// ---- choosing a buzzer ----

const picker = $('picker');
let previews; // made on the first tap, as phones only allow sound after one
let picked; // the one being listened to
let claiming; // the one we asked the server for
let offerPicker = false; // just joined, so show the list once, when no question is being played

const choices = new Map(BUZZERS.map((b) => {
  const owner = h('small');
  const el = h('button', { type: 'button', class: 'choice', onclick: () => listen(b.id) }, h('span', {}, b.name), owner);
  return [b.id, { el, owner }];
}));
$('picker-list').append(...[...new Set(BUZZERS.map((b) => b.group))].map((group) => h('section', {},
  h('h3', {}, group),
  h('div', { class: 'choices' }, BUZZERS.filter((b) => b.group === group).map((b) => choices.get(b.id).el)))));

function listen(id) {
  picked = id;
  $('picker-error').hidden = true;
  renderPicker();
  if (!window.AudioContext) return;
  if (!previews) {
    const audio = new AudioContext();
    previews = { audio, player: createBuzzerPlayer(audio) };
  }
  previews.audio.resume();
  previews.player.play(id);
}

function renderPicker() {
  const { me, taken } = state;
  for (const [id, { el, owner }] of choices) {
    el.disabled = id in taken;
    el.setAttribute('aria-pressed', String(id === picked));
    owner.textContent = id in taken ? `Taken by ${taken[id]}` : id === me.buzzer ? 'Yours' : '';
  }
  const mine = picked === me.buzzer;
  $('picker-use').textContent = !picked ? 'Pick a buzzer' : mine ? `Keep ${buzzerById(picked).name}` : `Use ${buzzerById(picked).name}`;
  $('picker-use').disabled = !picked || picked in taken;
}

function openPicker() {
  picked = state.me.buzzer;
  claiming = undefined;
  $('picker-error').hidden = true;
  renderPicker();
  picker.showModal();
  choices.get(picked)?.el.scrollIntoView({ block: 'center' });
}

function pickerError(message) {
  claiming = undefined;
  $('picker-error').textContent = message;
  $('picker-error').hidden = false;
}

// Runs on every update: the list shows what others take as they take it.
function updatePicker() {
  if (!state.me) { picker.close(); return; }
  if (claiming && state.me.buzzer === claiming) picker.close();
  else if (claiming && claiming in state.taken) pickerError(`${state.taken[claiming]} just took that one. Pick another.`);
  if (state.phase === 'open' && state.canBuzz) picker.close(); // never in the way of the button
  else if (offerPicker && !['reading', 'open', 'locked'].includes(state.phase)) {
    offerPicker = false;
    if (!picker.open) openPicker();
  }
  if (picker.open) renderPicker();
}

$('change-buzzer').addEventListener('click', openPicker);
$('picker-close').addEventListener('click', () => picker.close());
$('picker-use').addEventListener('click', () => {
  if (picked === state.me.buzzer) { picker.close(); return; }
  if (socket.send({ type: 'buzzer', id: picked })) claiming = picked;
  else pickerError('That did not send. Check your connection and try again.');
});
picker.addEventListener('close', () => { claiming = undefined; previews?.player.stop(); });

// ---- game ----

function look() {
  const { phase, me, winner, asked, lockedOut } = state;
  const points = `${plural(me.score, 'point')}`;
  if (phase === 'reading') return ['wait', 'Listen…', 'The button goes live when the question has been read out.'];
  if (phase === 'open' && lockedOut) return ['out', 'Sit this one out', 'You have had your go at this question.'];
  if (phase === 'open' && pressedTurn === state.turn) return ['pressed', 'Buzzed!', 'Checking who was fastest…'];
  if (phase === 'open') return ['open', 'Go!', 'Hit the button if you know it.'];
  if (phase === 'locked' && me.won) return ['won', 'You’re first!', `Say your answer. You buzzed in ${seconds(winner.ms)}.`];
  if (phase === 'locked' && state.buzz) return ['out', `You were ${ordinal(state.buzz.place)}`, `You buzzed in ${seconds(state.buzz.ms)}. ${winner.name} got there first, in ${seconds(winner.ms)}.`];
  if (phase === 'locked' && pressedTurn === state.turn) return ['out', 'Buzzed!', `${winner.name} got there first.`];
  if (phase === 'locked' && state.canBuzz) return ['late', `${winner.name} got there first`, 'You can still buzz to see how fast you were.'];
  if (phase === 'locked') return ['out', `${winner.name} got there first`, 'Stay ready in case they get it wrong.'];
  if (phase === 'result' && me.won) return ['won', 'Correct!', `You have ${points}.`];
  if (phase === 'result') return ['wait', winner ? `${winner.name} got it` : 'Nobody got that one', 'Next question coming up.'];
  if (phase === 'intro') return ['wait', state.round.title, 'Get ready. The button goes live with the first question.'];
  if (phase === 'roundEnd') return ['wait', 'End of the round', `You got ${plural(me.roundScore, 'point')} this round and have ${me.score} in total.`];
  if (phase === 'finished') return ['wait', me.rank === 1 && me.score > 0 ? 'You won!' : 'That’s the end', `You finished number ${me.rank} with ${points}.`];
  return ['wait', 'You’re in', asked ? 'Next question coming up.' : 'The button goes live when the quiz master starts a question.'];
}

// The question while it is being played. Once it ends the answer joins it, on
// top so that a long question cannot push it out of sight.
function questionCard() {
  const { phase, question, answer, hint } = state;
  const showing = ['reading', 'open', 'locked', 'result'].includes(phase);
  region($('question'), [showing, question, answer, hint], () => {
    $('question').scrollTop = 0;
    return showing ? [
      answer && h('p', { class: `play-answer${answer.length > 60 ? ' long' : ''}` }, h('small', {}, 'Answer'), answer),
      question && h('p', { class: `play-question${question.length > 80 ? ' long' : ''}` }, question),
      hint && h('p', { class: 'play-hint' }, h('strong', {}, 'Hint: '), hint),
    ] : [];
  });
}

function render() {
  $('game').hidden = !state.me;
  $('join').hidden = !!state.me;
  $('join-title').textContent = state.title;
  $('join-late').hidden = state.phase === 'lobby' || state.phase === 'finished';
  document.title = state.title;
  // Never let the name form or the pictures cover a live buzzer.
  if (!state.me || state.phase === 'open') $('rename').close();
  if (state.me && state.phase === 'open') $('picture').close();
  if (!state.me) {
    document.body.dataset.look = 'wait';
    return;
  }
  const [name, headline, detail] = look();
  document.body.dataset.look = name;
  $('headline').textContent = headline;
  $('detail').textContent = detail;
  questionCard();
  $('me').textContent = state.me.name;
  $('me').setAttribute('aria-label', `${state.me.name}, change your name`);
  $('me').disabled = state.phase === 'open';
  region($('me-avatar'), [state.me.name, state.me.colour, state.me.photo, state.me.avatar], () => avatar(state.me));
  $('photo-change').textContent = state.me.photo || state.me.avatar ? 'Change' : 'Add picture';
  $('me-picture').disabled = state.phase === 'open';
  $('score').textContent = plural(state.me.score, 'point');
  buzzer.disabled = name !== 'open' && name !== 'late';
  $('change-buzzer').textContent = `Buzzer: ${buzzerById(state.me.buzzer)?.name ?? 'none'}`;
  $('change-buzzer').disabled = name === 'open' || name === 'pressed';
}

const socket = connect({ role: 'player', code }, {
  onState(next) {
    const justOpened = next.phase === 'open' && next.canBuzz && next.turn !== state?.turn;
    const justWon = next.phase === 'locked' && next.me?.won && state?.phase !== 'locked';
    const changed = state && state.phase !== next.phase;
    // The server is the authority: after a reconnect it knows whether we buzzed.
    if (next.canBuzz) pressedTurn = 0;
    else if (next.phase === 'open' && !next.lockedOut) pressedTurn = next.turn;
    state = next;
    render();
    updatePicker();
    if (changed) {
      const { phase, me, theme } = next;
      if (phase === 'result' && me?.won) celebrations.correct(theme);
      else if (phase === 'finished' && me?.rank === 1 && me.score > 0) celebrations.winner(theme);
      else celebrations.stop();
    }
    if (justOpened) navigator.vibrate?.(40);
    if (justWon) navigator.vibrate?.([80, 60, 160]);
  },
  onGone() {
    for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
    celebrations.stop();
    document.title = 'Thingamaquiz';
  },
});

function buzz() {
  if (!state?.me || !state.canBuzz || pressedTurn === state.turn) return;
  if (!socket.send({ type: 'buzz', turn: state.turn })) return;
  pressedTurn = state.turn;
  navigator.vibrate?.(30);
  render();
}
// pointerdown, not click: a click only fires once the finger lifts.
buzzer.addEventListener('pointerdown', buzz);
buzzer.addEventListener('click', buzz);
buzzer.addEventListener('contextmenu', (e) => e.preventDefault());
addEventListener('keydown', (e) => {
  if (e.target.closest?.('dialog, #change-buzzer:enabled, #me-picture:enabled, #me:enabled')) return;
  if (e.code === 'Space' && !e.repeat && state?.me) { e.preventDefault(); buzz(); }
});

$('join').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('name').value;
  const { error } = await post(`${appUrl}api/quizzes/${code}/join`, { name });
  showError(e.target, error);
  if (error) return;
  remember(name.trim());
  $('name').blur();
  offerPicker = true;
  socket.reopen(); // reconnect so the socket carries the new cookie
  if (pendingPicture) sendPicture(pendingPicture);
  pendingPicture = undefined;
});

// ---- changing name ----

$('me').addEventListener('click', () => {
  $('new-name').value = state.me.name;
  showError($('rename-form'));
  $('rename').showModal();
  $('new-name').select();
});
$('rename-cancel').addEventListener('click', () => $('rename').close());
$('rename-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('new-name').value;
  // The cookie says who we are, so joining again renames us and keeps the score.
  const { error } = await post(`${appUrl}api/quizzes/${code}/join`, { name });
  if (error) {
    if ($('rename').open) showError(e.target, error);
    else toast(error); // a question started while it was sending
    return;
  }
  remember(name.trim());
  $('rename').close();
});
keepAwake();
