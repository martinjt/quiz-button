import { $, codeFromPath, connect, keepAwake, plural, post, seconds, showError } from '/common.js';

const code = codeFromPath();
const buzzer = $('buzzer');
let state;
let pressedRound = 0; // the round this phone last buzzed in

const remembered = () => { try { return localStorage.getItem('name') ?? ''; } catch { return ''; } };
const remember = (name) => { try { localStorage.setItem('name', name); } catch { /* private mode */ } };
$('name').value = remembered();

function look() {
  const { phase, me, winner, asked, lockedOut } = state;
  const points = `${plural(me.score, 'point')}`;
  if (phase === 'open' && lockedOut) return ['out', 'Sit this one out', 'You have had your go at this question.'];
  if (phase === 'open' && pressedRound === state.round) return ['pressed', 'Buzzed!', 'Checking who was fastest…'];
  if (phase === 'open') return ['open', 'Go!', 'Hit the button if you know it.'];
  if (phase === 'locked' && me.won) return ['won', 'You’re first!', `Say your answer. You buzzed in ${seconds(winner.ms)}.`];
  if (phase === 'locked') return ['out', `${winner.name} got there first`, 'Stay ready in case they get it wrong.'];
  if (phase === 'result' && me.won) return ['won', 'Correct!', `You have ${points}.`];
  if (phase === 'result') return ['wait', winner ? `${winner.name} got it` : 'Nobody got that one', 'Next question coming up.'];
  if (phase === 'finished') return ['wait', me.rank === 1 && me.score > 0 ? 'You won!' : 'That’s the end', `You finished number ${me.rank} with ${points}.`];
  return ['wait', 'You’re in', asked ? 'Next question coming up.' : 'The button goes live when the quiz master starts a question.'];
}

function render() {
  $('game').hidden = !state.me;
  $('join').hidden = !!state.me;
  $('join-title').textContent = state.title;
  document.title = state.title;
  if (!state.me) {
    document.body.dataset.look = 'wait';
    return;
  }
  const [name, headline, detail] = look();
  document.body.dataset.look = name;
  $('headline').textContent = headline;
  $('detail').textContent = detail;
  $('me').textContent = state.me.name;
  $('score').textContent = plural(state.me.score, 'point');
  buzzer.disabled = name !== 'open';
}

const socket = connect({ role: 'player', code }, {
  onState(next) {
    const justOpened = next.phase === 'open' && next.canBuzz && next.round !== state?.round;
    const justWon = next.phase === 'locked' && next.me?.won && state?.phase !== 'locked';
    // The server is the authority: after a reconnect it knows whether we buzzed.
    if (next.phase === 'open' && next.canBuzz) pressedRound = 0;
    else if (next.phase === 'open' && !next.lockedOut) pressedRound = next.round;
    state = next;
    render();
    if (justOpened) navigator.vibrate?.(40);
    if (justWon) navigator.vibrate?.([80, 60, 160]);
  },
});

function buzz() {
  if (!state?.me || state.phase !== 'open' || state.lockedOut || pressedRound === state.round) return;
  if (!socket.send({ type: 'buzz', round: state.round })) return;
  pressedRound = state.round;
  navigator.vibrate?.(30);
  render();
}
// pointerdown, not click: a click only fires once the finger lifts.
buzzer.addEventListener('pointerdown', buzz);
buzzer.addEventListener('click', buzz);
buzzer.addEventListener('contextmenu', (e) => e.preventDefault());
addEventListener('keydown', (e) => {
  if (e.code === 'Space' && !e.repeat && state?.me) { e.preventDefault(); buzz(); }
});

$('join').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('name').value;
  const { error } = await post(`/api/quizzes/${code}/join`, { name });
  showError(e.target, error);
  if (error) return;
  remember(name.trim());
  $('name').blur();
  socket.reopen(); // reconnect so the socket carries the new cookie
});
keepAwake();
