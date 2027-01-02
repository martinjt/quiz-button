import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BUZZERS } from '../public/buzzers.js';
import { MAX_COMPENSATION_MS, Quiz } from '../quiz.js';

const everyone = () => true;
function setup(...names) {
  const quiz = new Quiz({ code: 'BCDF', hostKey: 'k', title: 'T' });
  return [quiz, ...names.map((n) => quiz.join(`token-${n}`, n).player)];
}

test('the first buzz wins', () => {
  const [quiz, ann, bob] = setup('Ann', 'Bob');
  quiz.start(1000);
  assert.ok(quiz.buzz(bob.id, quiz.turn, 1300, 0));
  assert.ok(quiz.buzz(ann.id, quiz.turn, 1301, 0));
  assert.ok(quiz.settle(quiz.turn));
  assert.equal(quiz.winner.name, 'Bob');
  assert.equal(quiz.winner.ms, 300);
});

test('a hint stays with the quiz master until it is shown, then until the question ends', () => {
  const [quiz, ann] = setup('Ann', 'Bob');
  quiz.addQuestions([{ text: 'Q', answer: 'A', hint: ' H ' }, { text: 'Q2' }]);
  const hints = () => ['host', 'tv', 'player'].map((role) => quiz.view(role, { playerId: ann.id, isConnected: everyone }).hint);
  quiz.showHint(); // nothing to show yet
  quiz.start(0);
  assert.deepEqual(hints(), ['H', '', '']);
  quiz.buzz(ann.id, quiz.turn, 5, 0);
  quiz.settle(quiz.turn);
  quiz.showHint(); // not while Ann is answering
  assert.deepEqual(hints(), ['H', '', '']);
  quiz.markWrong(10, everyone);
  quiz.showHint();
  assert.deepEqual(hints(), ['H', 'H', 'H']);
  quiz.close();
  assert.deepEqual(hints(), ['H', '', '']);
  quiz.start(20);
  quiz.showHint(); // this one has none
  assert.deepEqual(hints(), ['', '', '']);
  assert.equal(quiz.view('host', { isConnected: everyone }).hinted, false);
});

test('a question saved before there were hints still plays', () => {
  const [old] = setup('Ann');
  old.addQuestion('Q', 'A');
  old.start(0);
  const data = JSON.parse(JSON.stringify(old));
  for (const q of [data.current, data.rounds[0].questions[0]]) { delete q.hint; delete q.hinted; }
  const quiz = Quiz.from(data, 0);
  quiz.showHint();
  assert.equal(quiz.view('host', { isConnected: everyone }).hint, '');
  quiz.close();
  quiz.start(0, quiz.allQuestions[0].id);
  assert.equal(quiz.view('host', { isConnected: everyone }).hint, '');
});

test('a faster player on a slower network still wins', () => {
  const [quiz, ann, bob] = setup('Ann', 'Bob');
  quiz.start(0);
  quiz.buzz(ann.id, quiz.turn, 410, 10); // reacted in 400
  assert.equal(quiz.settleDelay([120]), 120); // waits long enough for Bob
  quiz.buzz(bob.id, quiz.turn, 500, 120); // reacted in 380
  quiz.settle(quiz.turn);
  assert.equal(quiz.winner.name, 'Bob');
});

test('buzzing after the winner joins the leaderboard without changing who won', () => {
  const [quiz, ann, bob, cat, dan] = setup('Ann', 'Bob', 'Cat', 'Dan');
  const view = (player) => quiz.view('player', { playerId: player.id, isConnected: everyone });
  quiz.start(0);
  quiz.buzz(ann.id, quiz.turn, 412.3456, 0);
  assert.deepEqual(quiz.leaderboard(), []); // nothing shows until the winner is settled
  quiz.settle(quiz.turn);
  assert.equal(quiz.winner.ms, 412.3); // 0.4123s
  assert.ok(view(bob).canBuzz);
  assert.ok(quiz.buzz(bob.id, quiz.turn, 900, 0));
  assert.ok(quiz.buzz(cat.id, quiz.turn, 910, 100)); // reacted in 810
  assert.ok(quiz.buzz(dan.id, quiz.turn, 600, 250)); // reacted in 350, but too late to win
  assert.equal(quiz.buzz(bob.id, quiz.turn, 950, 0), false);
  assert.equal(quiz.winner.id, ann.id);
  assert.deepEqual(quiz.view('tv', { isConnected: everyone }).leaderboard.map((b) => [b.name, b.ms]),
    [['Ann', 412.3], ['Dan', 350], ['Cat', 810], ['Bob', 900]]);
  assert.deepEqual(view(cat).buzz, { place: 3, ms: 810 });

  // After a restart there is no clock left to time a late buzz with.
  const copy = Quiz.from(JSON.parse(JSON.stringify(quiz)), 5);
  assert.equal(copy.leaderboard().length, 4);
  copy.buzzes.pop();
  assert.equal(copy.canBuzz(dan.id), false);

  quiz.markWrong(1000, everyone);
  assert.deepEqual(quiz.leaderboard(), []);
  assert.equal(quiz.buzz(ann.id, quiz.turn, 1100, 0), false);
  assert.ok(quiz.buzz(bob.id, quiz.turn, 1100, 0));
});

test('network credit is capped', () => {
  const [quiz, ann] = setup('Ann');
  quiz.start(0);
  quiz.buzz(ann.id, quiz.turn, 1000, 9000);
  quiz.settle(quiz.turn);
  assert.equal(quiz.winner.ms, 1000 - MAX_COMPENSATION_MS);
  assert.equal(quiz.settleDelay([9000]), MAX_COMPENSATION_MS);
});

test('buzzes that are early, stale, repeated or from strangers are ignored', () => {
  const [quiz, ann] = setup('Ann');
  assert.equal(quiz.buzz(ann.id, 0, 0, 0), false);
  quiz.start(0);
  assert.equal(quiz.buzz(ann.id, quiz.turn - 1, 5, 0), false);
  assert.equal(quiz.buzz('stranger', quiz.turn, 5, 0), false);
  assert.equal(quiz.buzz(ann.id, quiz.turn, 5, 0), true);
  assert.equal(quiz.buzz(ann.id, quiz.turn, 6, 0), false);
});

test('a wrong answer reopens the buzzers for everyone else', () => {
  const [quiz, ann, bob] = setup('Ann', 'Bob');
  quiz.start(0);
  quiz.buzz(ann.id, quiz.turn, 5, 0);
  quiz.settle(quiz.turn);
  quiz.markWrong(10, everyone);
  assert.equal(quiz.phase, 'open');
  assert.equal(quiz.buzz(ann.id, quiz.turn, 15, 0), false);
  assert.equal(quiz.buzz(bob.id, quiz.turn, 15, 0), true);
  quiz.settle(quiz.turn);
  quiz.markWrong(20, everyone);
  assert.equal(quiz.phase, 'result');
  assert.equal(quiz.winner, null);
  quiz.start(30);
  assert.deepEqual(quiz.lockedOut, []);
});

test('correct answers score, and restart clears scores', () => {
  const [quiz, ann] = setup('Ann');
  quiz.addQuestion('Q1', 'A1');
  quiz.start(0);
  quiz.buzz(ann.id, quiz.turn, 5, 0);
  quiz.settle(quiz.turn);
  quiz.markCorrect();
  quiz.markCorrect();
  assert.equal(ann.score, 1);
  quiz.finish();
  quiz.restart();
  assert.equal(ann.score, 0);
  assert.equal(quiz.rounds[0].questions[0].asked, false);
});

test('names are cleaned and must be unique', () => {
  const [quiz, ann] = setup('Ann');
  assert.ok(quiz.join('t2', '  ann ').error);
  assert.ok(quiz.join('t2', ' \n ').error);
  assert.equal(quiz.join('token-Ann', 'Annie').player, ann);
  assert.equal(quiz.players.length, 1);
});

test('a new name keeps the score and shows everywhere, even mid-answer', () => {
  const [quiz, ann, bob] = setup('Ann', 'Bob');
  ann.score = 3;
  quiz.start(0);
  quiz.buzz(ann.id, quiz.turn, 5, 0);
  quiz.settle(quiz.turn);
  quiz.join('token-Bob', 'Bobby');
  assert.equal(quiz.winner.name, 'Ann');
  assert.ok(quiz.join('token-Ann', 'bobby').error);
  quiz.join('token-Ann', 'Annie');
  assert.equal(quiz.winner.name, 'Annie');
  assert.deepEqual([ann.name, ann.score, bob.name], ['Annie', 3, 'Bobby']);
});

test('players and the TV get the question at once but the answer only at the end', () => {
  const [quiz, ann] = setup('Ann');
  quiz.addQuestion('Q1', 'SECRET');
  quiz.start(0);
  const see = (role) => JSON.stringify(quiz.view(role, { playerId: ann.id, isConnected: everyone }));
  assert.ok(!see('tv').includes('SECRET'));
  assert.ok(!see('player').includes('SECRET'));
  for (const role of ['tv', 'player']) assert.ok(see(role).includes('Q1'));
  quiz.buzz(ann.id, quiz.turn, 5, 0);
  quiz.settle(quiz.turn);
  for (const role of ['tv', 'player']) assert.ok(!see(role).includes('SECRET'));
  for (const role of ['tv', 'player', 'host']) assert.ok(!see(role).includes('token-Ann'));
  quiz.close();
  for (const role of ['tv', 'player']) assert.ok(see(role).includes('SECRET'));
});

test('removing the player who is answering frees up the question', () => {
  const [quiz, ann] = setup('Ann', 'Bob');
  quiz.start(0);
  quiz.buzz(ann.id, quiz.turn, 5, 0);
  quiz.settle(quiz.turn);
  quiz.removePlayer(ann.id, 10, everyone);
  assert.equal(quiz.phase, 'open');
});

test('buzzers stay shut until the question has been read out', () => {
  const [quiz, ann] = setup('Ann');
  quiz.addQuestions([{ text: 'Q1' }, { text: 'Q2' }]);
  quiz.start(0, undefined, { readFirst: true });
  assert.equal(quiz.phase, 'reading');
  assert.equal(quiz.buzz(ann.id, quiz.turn, 5, 0), false);
  quiz.start(6); // ignored
  assert.equal(quiz.asked, 1);
  assert.equal(Quiz.from(JSON.parse(JSON.stringify(quiz)), 10).phase, 'open'); // nothing left to wait for
  quiz.finishReading(4000);
  assert.ok(quiz.buzz(ann.id, quiz.turn, 4300, 0));
  quiz.settle(quiz.turn);
  assert.equal(quiz.winner.ms, 300); // timed from when they opened
  quiz.finishReading(5000);
  assert.equal(quiz.phase, 'locked');
  quiz.markCorrect();
  quiz.start(6000, undefined, { readFirst: true });
  assert.equal(quiz.winner, null);
  quiz.close();
  assert.equal(quiz.phase, 'result');
  quiz.start(7000, undefined, { readFirst: true }); // unwritten, so nothing to read
  assert.equal(quiz.phase, 'open');
});

test('a saved quiz comes back with a fresh turn', () => {
  const [quiz, ann] = setup('Ann');
  quiz.start(5000);
  const copy = Quiz.from(JSON.parse(JSON.stringify(quiz)), 10);
  assert.equal(copy.phase, 'open');
  assert.equal(copy.openedAt, 10);
  assert.ok(copy.buzz(ann.id, copy.turn, 20, 0));
});

test('rounds: intro, questions in order, round scores and moving on', () => {
  const [quiz, ann, bob] = setup('Ann', 'Bob');
  quiz.addQuestions([{ text: 'S1', round: 'Space' }, { text: 'A1', round: 'Art' }, { text: 'S2', round: 'space' }]);
  assert.deepEqual(quiz.rounds.map((r) => [r.name, r.questions.length]), [['Space', 2], ['Art', 1]]);
  const play = (player) => {
    quiz.start(0);
    quiz.buzz(player.id, quiz.turn, 5, 0);
    quiz.startRound(); // ignored while a question is live
    quiz.settle(quiz.turn);
    quiz.markCorrect();
    return quiz.current.text;
  };
  quiz.startRound();
  assert.equal(quiz.phase, 'intro');
  assert.deepEqual([play(ann), play(ann)], ['S1', 'S2']);
  assert.equal(quiz.nextQuestion(), undefined); // does not run on into the next round
  quiz.finishRound();
  assert.equal(quiz.phase, 'roundEnd');
  assert.deepEqual([ann.score, ann.roundScore], [2, 2]);
  quiz.startRound();
  assert.deepEqual([quiz.round.name, ann.score, ann.roundScore], ['Art', 2, 0]);
  assert.equal(play(bob), 'A1');
  assert.equal(quiz.round.asked, 1);
  quiz.finishRound();
  assert.equal(quiz.nextRound(), undefined);
  quiz.finish();
  assert.equal(quiz.phase, 'finished');
  quiz.restart();
  assert.deepEqual([quiz.round.name, quiz.round.asked, ann.roundScore], ['Space', 0, 0]);
});

test('starting a question from another round moves to that round', () => {
  const [quiz] = setup('Ann');
  quiz.addQuestions([{ text: 'S1', round: 'Space' }, { text: 'A1', round: 'Art' }]);
  quiz.start(0, quiz.rounds[1].questions[0].id);
  assert.equal(quiz.round.name, 'Art');
});

test('the round being played, and the last one left, cannot be removed', () => {
  const [quiz] = setup('Ann');
  const [first] = quiz.rounds;
  quiz.removeRound(first.id);
  assert.equal(quiz.rounds.length, 1);
  const second = quiz.addRound('  ');
  assert.equal(quiz.roundTitle(second), 'Round 2');
  quiz.startRound(second.id);
  quiz.removeRound(second.id);
  assert.equal(quiz.rounds.length, 2);
  quiz.removeRound(first.id);
  assert.deepEqual(quiz.rounds, [second]);
});

test('a quiz saved before rounds existed still loads', () => {
  const questions = [{ id: 'q1', text: 'Q1', answer: 'A', asked: true }, { id: 'q2', text: 'Q2', answer: '', asked: false }];
  const old = { code: 'BCDF', hostKey: 'k', title: 'T', players: [{ id: 'p', name: 'Ann', score: 3 }], questions, phase: 'result', round: 4, asked: 1 };
  const quiz = Quiz.from(old, 0);
  assert.equal(quiz.nextQuestion().text, 'Q2');
  assert.equal(quiz.round.asked, 1);
  assert.equal(quiz.view('host', { isConnected: everyone }).rounds.length, 1);
  assert.ok(!('questions' in quiz.toJSON()));
});

test('each buzzer belongs to one player', () => {
  assert.equal(new Set(BUZZERS.map((b) => b.id)).size, BUZZERS.length);
  const [quiz, ann, bob] = setup('Ann', 'Bob');
  assert.notEqual(ann.buzzer, bob.buzzer);
  const spare = quiz.spareBuzzer();
  assert.equal(quiz.chooseBuzzer(ann.id, spare), true);
  assert.equal(quiz.chooseBuzzer(bob.id, spare), false);
  for (const bad of ['nope', '__proto__', null, {}]) assert.equal(quiz.chooseBuzzer(bob.id, bad), false);
  assert.equal(quiz.view('player', { playerId: bob.id, isConnected: everyone }).taken[spare], 'Ann');
  quiz.start(0);
  quiz.buzz(ann.id, quiz.turn, 5, 0);
  quiz.settle(quiz.turn);
  assert.equal(quiz.view('tv', { isConnected: everyone }).winner.buzzer, spare);
  quiz.removePlayer(ann.id, 10, everyone);
  assert.equal(quiz.chooseBuzzer(bob.id, spare), true);
});

test('buzzers run out gracefully, and older saved quizzes are given some', () => {
  const [quiz] = setup(...Array.from({ length: BUZZERS.length + 1 }, (_, i) => `P${i}`));
  assert.equal(new Set(quiz.players.map((p) => p.buzzer)).size, BUZZERS.length + 1);
  assert.equal(quiz.players.at(-1).buzzer, null);
  const [old] = setup('Ann', 'Bob');
  const data = JSON.parse(JSON.stringify(old));
  for (const p of data.players) delete p.buzzer;
  const [a, b] = Quiz.from(data, 0).players;
  assert.ok(a.buzzer && b.buzzer && a.buzzer !== b.buzzer);
});

test('players can join at any point in the game', () => {
  const [quiz, ann] = setup('Ann');
  const joinLate = (phase) => {
    assert.equal(quiz.phase, phase);
    const { player } = quiz.join(`late-${phase}`, `Late ${phase}`);
    assert.equal(player.score, 0);
    return player;
  };
  quiz.startRound();
  joinLate('intro');
  quiz.start(0);
  const cat = joinLate('open');
  assert.ok(quiz.buzz(ann.id, quiz.turn, 300, 0));
  assert.ok(quiz.buzz(cat.id, quiz.turn, 200, 0)); // the question they walked in on
  quiz.settle(quiz.turn);
  assert.equal(quiz.winner.id, cat.id);
  const dan = joinLate('locked');
  quiz.markWrong(1000, everyone);
  assert.ok(quiz.buzz(dan.id, quiz.turn, 1200, 0)); // and one reopened after a wrong answer
  quiz.settle(quiz.turn);
  quiz.markCorrect();
  joinLate('result');
  quiz.finishRound();
  joinLate('roundEnd');
  assert.equal(dan.score, 1);
});

test('a question is read out, hinted at, then buzzed for by latecomers too', () => {
  const [quiz, ann, bob] = setup('Ann', 'Bob');
  quiz.addQuestion('Largest planet?', 'Jupiter', quiz.roundId, 'Gas giant');
  quiz.start(0, undefined, { readFirst: true });
  quiz.showHint(); // the buzzers are not open yet
  assert.equal(quiz.phase, 'reading');
  assert.equal(quiz.view('tv', { isConnected: everyone }).hint, '');
  quiz.finishReading(1000);
  quiz.showHint();
  assert.equal(quiz.view('tv', { isConnected: everyone }).hint, 'Gas giant');
  assert.ok(quiz.buzz(ann.id, quiz.turn, 1300, 0));
  quiz.settle(quiz.turn);
  assert.ok(quiz.buzz(bob.id, quiz.turn, 1900, 0));
  assert.deepEqual(quiz.leaderboard().map((b) => [b.name, b.ms]), [['Ann', 300], ['Bob', 900]]);
  const tv = quiz.view('tv', { isConnected: everyone });
  assert.equal(tv.hint, 'Gas giant');
  assert.equal(tv.leaderboard.length, 2);
});
