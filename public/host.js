import { $, codeFromPath, connect, h, joinUrl, keepAwake, plural, qr, region, seconds, withoutScheme } from '/common.js';

const code = codeFromPath();
const socket = connect({ role: 'host', code, key: location.hash.slice(1) }, { onState: render });
const act = (type, extra) => () => socket.send({ type, ...extra });
const button = (style, label, onclick, extra) => h('button', { class: `btn ${style}`, type: 'button', onclick, ...extra }, label);

function stage(s) {
  const connected = s.players.filter((p) => p.connected).length;
  const next = s.questions.find((q) => !q.asked);
  const startLabel = s.asked ? 'Start next question' : 'Start question';
  const upNext = next
    ? [h('p', { class: 'kicker' }, 'Up next'), h('p', { class: 'stage-question' }, next.text), next.answer && h('p', { class: 'answer' }, `Answer: ${next.answer}`)]
    : [h('p', { class: 'stage-question' }, 'Read out a question, then start the buzzers.')];
  const question = [
    h('p', { class: 'kicker' }, `Question ${s.asked}`),
    s.question && h('p', { class: 'stage-question' }, s.question),
    s.answer && h('p', { class: 'answer' }, `Answer: ${s.answer}`),
  ];

  switch (s.phase) {
    case 'open':
      return [
        h('h2', {}, 'Buzzers are live'), ...question,
        h('div', { class: 'row' }, button('white', 'Nobody knows it', act('close'))),
      ];
    case 'locked':
      return [
        h('h2', {}, `${s.winner.name} buzzed first`), h('p', { class: 'time' }, seconds(s.winner.ms)), ...question,
        h('div', { class: 'row big' }, button('green', 'Correct', act('correct')), button('red', 'Wrong', act('wrong'))),
        h('p', { class: 'hint' }, 'Wrong reopens the buzzers for everyone else.'),
        h('div', { class: 'row' }, button('quiet', 'End question', act('close'))),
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
    h('span', { class: 'dot' }),
    h('span', { class: 'name' }, p.name, !p.connected && h('small', {}, 'offline'), p.lockedOut && h('small', {}, 'sitting out')),
    button('step', '−', act('score', { id: p.id, delta: -1 }), { 'aria-label': `Take a point from ${p.name}` }),
    h('strong', {}, String(p.score)),
    button('step', '+', act('score', { id: p.id, delta: 1 }), { 'aria-label': `Give ${p.name} a point` }),
    button('step', '×', () => { if (confirm(`Remove ${p.name} from the quiz?`)) act('removePlayer', { id: p.id })(); }, { 'aria-label': `Remove ${p.name}` }));
}

function questionRow(q, canStart) {
  return h('li', { class: q.asked ? 'asked' : '' },
    h('span', { class: 'name' }, q.text, q.answer && h('small', {}, q.answer)),
    button('step wide', q.asked ? 'Ask again' : 'Start', act('start', { id: q.id }), { disabled: !canStart, 'aria-label': `Start: ${q.text}` }),
    button('step', '×', act('removeQuestion', { id: q.id }), { 'aria-label': `Delete: ${q.text}` }));
}

function render(s) {
  document.body.dataset.phase = s.phase === 'result' && !s.winner ? 'nobody' : s.phase;
  document.title = `${s.title}: quiz master`;
  $('title').textContent = s.title;
  $('code').textContent = s.code;
  const connected = s.players.filter((p) => p.connected).length;
  const next = s.questions.find((q) => !q.asked);
  region($('stage'), [s.phase, s.round, s.asked, s.winner, s.question, s.answer, connected, next], () => stage(s));
  $('count').textContent = s.players.length || '';
  region($('players'), s.players, () => s.players.length
    ? h('ul', { class: 'list' }, s.players.map(playerRow))
    : h('p', { class: 'hint' }, 'Nobody has joined yet. Put the TV view up so people can scan the code.'));
  const canStart = connected > 0 && s.phase !== 'open' && s.phase !== 'locked';
  region($('questions'), [s.questions, canStart], () => s.questions.length
    ? h('ul', { class: 'list' }, s.questions.map((q) => questionRow(q, canStart))) : undefined);
}

$('add').addEventListener('submit', (e) => {
  e.preventDefault();
  if (!socket.send({ type: 'addQuestion', text: $('q').value, answer: $('a').value })) return;
  e.target.reset();
  $('q').focus();
});

// ---- getting it onto the TV ----

const tvUrl = `${location.origin}/tv/${code}`;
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
