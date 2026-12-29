import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MAX_COMPENSATION_MS, Quiz } from '../quiz.js';

const everyone = () => true;
function setup(...names) {
  const quiz = new Quiz({ code: 'BCDF', hostKey: 'k', title: 'T' });
  return [quiz, ...names.map((n) => quiz.join(`token-${n}`, n).player)];
}

test('the first buzz wins', () => {
  const [quiz, ann, bob] = setup('Ann', 'Bob');
  quiz.start(1000);
  assert.ok(quiz.buzz(bob.id, quiz.round, 1300, 0));
  assert.ok(quiz.buzz(ann.id, quiz.round, 1301, 0));
  assert.ok(quiz.settle(quiz.round));
  assert.equal(quiz.winner.name, 'Bob');
  assert.equal(quiz.winner.ms, 300);
});

test('a faster player on a slower network still wins', () => {
  const [quiz, ann, bob] = setup('Ann', 'Bob');
  quiz.start(0);
  quiz.buzz(ann.id, quiz.round, 410, 10); // reacted in 400
  assert.equal(quiz.settleDelay([120]), 120); // waits long enough for Bob
  quiz.buzz(bob.id, quiz.round, 500, 120); // reacted in 380
  quiz.settle(quiz.round);
  assert.equal(quiz.winner.name, 'Bob');
});

test('network credit is capped', () => {
  const [quiz, ann] = setup('Ann');
  quiz.start(0);
  quiz.buzz(ann.id, quiz.round, 1000, 9000);
  quiz.settle(quiz.round);
  assert.equal(quiz.winner.ms, 1000 - MAX_COMPENSATION_MS);
  assert.equal(quiz.settleDelay([9000]), MAX_COMPENSATION_MS);
});

test('buzzes that are early, stale, repeated or from strangers are ignored', () => {
  const [quiz, ann] = setup('Ann');
  assert.equal(quiz.buzz(ann.id, 0, 0, 0), false);
  quiz.start(0);
  assert.equal(quiz.buzz(ann.id, quiz.round - 1, 5, 0), false);
  assert.equal(quiz.buzz('stranger', quiz.round, 5, 0), false);
  assert.equal(quiz.buzz(ann.id, quiz.round, 5, 0), true);
  assert.equal(quiz.buzz(ann.id, quiz.round, 6, 0), false);
});

test('a wrong answer reopens the buzzers for everyone else', () => {
  const [quiz, ann, bob] = setup('Ann', 'Bob');
  quiz.start(0);
  quiz.buzz(ann.id, quiz.round, 5, 0);
  quiz.settle(quiz.round);
  quiz.markWrong(10, everyone);
  assert.equal(quiz.phase, 'open');
  assert.equal(quiz.buzz(ann.id, quiz.round, 15, 0), false);
  assert.equal(quiz.buzz(bob.id, quiz.round, 15, 0), true);
  quiz.settle(quiz.round);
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
  quiz.buzz(ann.id, quiz.round, 5, 0);
  quiz.settle(quiz.round);
  quiz.markCorrect();
  quiz.markCorrect();
  assert.equal(ann.score, 1);
  quiz.finish();
  quiz.restart();
  assert.equal(ann.score, 0);
  assert.equal(quiz.questions[0].asked, false);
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
  quiz.buzz(ann.id, quiz.round, 5, 0);
  quiz.settle(quiz.round);
  quiz.join('token-Bob', 'Bobby');
  assert.equal(quiz.winner.name, 'Ann');
  assert.ok(quiz.join('token-Ann', 'bobby').error);
  quiz.join('token-Ann', 'Annie');
  assert.equal(quiz.winner.name, 'Annie');
  assert.deepEqual([ann.name, ann.score, bob.name], ['Annie', 3, 'Bobby']);
});

test('the TV never gets the answer early, and nobody but the host gets secrets', () => {
  const [quiz, ann] = setup('Ann');
  quiz.addQuestion('Q1', 'SECRET');
  quiz.start(0);
  const see = (role) => JSON.stringify(quiz.view(role, { playerId: ann.id, isConnected: everyone }));
  assert.ok(!see('tv').includes('SECRET'));
  assert.ok(!see('player').includes('SECRET'));
  for (const role of ['tv', 'player', 'host']) assert.ok(!see(role).includes('token-Ann'));
  quiz.close();
  assert.ok(see('tv').includes('SECRET'));
});

test('removing the player who is answering frees up the question', () => {
  const [quiz, ann] = setup('Ann', 'Bob');
  quiz.start(0);
  quiz.buzz(ann.id, quiz.round, 5, 0);
  quiz.settle(quiz.round);
  quiz.removePlayer(ann.id, everyone);
  assert.equal(quiz.phase, 'open');
});

test('a saved quiz comes back with a fresh round', () => {
  const [quiz, ann] = setup('Ann');
  quiz.start(5000);
  const copy = Quiz.from(JSON.parse(JSON.stringify(quiz)), 10);
  assert.equal(copy.phase, 'open');
  assert.equal(copy.openedAt, 10);
  assert.ok(copy.buzz(ann.id, copy.round, 20, 0));
});
