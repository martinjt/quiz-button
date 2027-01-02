// The rules of the game. No I/O and no clocks: callers pass `now` (monotonic ms).
import { randomBytes, randomInt } from 'node:crypto';
import { BUZZERS, buzzerById } from './public/buzzers.js';
import { THEMES } from './public/themes.js';

// The most network delay we will credit back to a player.
export const MAX_COMPENSATION_MS = 250;
export const MAX_PLAYERS = 200;
export const MAX_QUESTIONS = 200; // across all rounds
export const MAX_ROUNDS = 30;
const MAX_CAST = 1000; // far more than a quiz can hold, but questions can come and go

const COLOURS = ['#f1f2ff', '#ff8fab', '#5ce1e6', '#b8f35d', '#ffa552', '#c8b6ff', '#7ae7b9', '#ff9b85'];

export const cleanText = (value, max) =>
  typeof value === 'string'
    ? [...value.replace(/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]+/gu, ' ').replace(/\s+/g, ' ').trim()].slice(0, max).join('')
    : '';

const newId = () => randomBytes(6).toString('base64url');
const newRound = (name = '') => ({ id: newId(), name: cleanText(name, 40), asked: 0, questions: [] });
const tenths = (ms) => Math.round(ms * 10) / 10; // shown as seconds to four decimal places
const compensation = (rtt) => Math.min(Math.max(rtt || 0, 0), MAX_COMPENSATION_MS);

export class Quiz {
  constructor({ code, hostKey, title }) {
    this.code = code;
    this.hostKey = hostKey;
    this.title = title;
    this.players = []; // { id, token, name, colour, score, roundScore, photo, avatar, buzzer }, with a photo or an avatar but never both
    // A quiz always has at least one round. With only one, rounds stay out of sight.
    this.rounds = [newRound()]; // { id, name, asked, questions: [{ id, text, answer, hint, asked }] }
    this.roundId = this.rounds[0].id; // the round being played
    this.phase = 'lobby'; // lobby | intro | reading | open | locked | result | roundEnd | finished
    this.turn = 0; // goes up every time buzzers open, so stale buzzes can be ignored
    this.asked = 0;
    this.current = null; // { text, answer, hint, hinted }, hinted once everyone can see the hint
    this.lockedOut = []; // player ids that already got this question wrong
    this.winner = null; // { id, name, colour, ms, buzzer }
    this.buzzes = []; // { id, ms } for everyone who has buzzed this turn, including after the winner
    this.voice = null; // { id, delivery, pace } when questions are read out
    // For a random voice each time: the voices to pick from, and [words, voice] for
    // each pick. Kept so the same words always get the same voice.
    this.voicePool = [];
    this.voiceCast = [];
    this.theme = 'classic'; // how the TV looks, one of THEMES
    this.openedAt = 0;
    this.updatedAt = Date.now();
  }

  setTitle(rawTitle) {
    this.title = cleanText(rawTitle, 60) || this.title;
  }

  setTheme(theme) {
    if (typeof theme === 'string' && Object.hasOwn(THEMES, theme)) this.theme = theme;
  }

  // ---- voices ----

  // Changes which voices to pick from. Picks that `keep` wants (their audio is
  // paid for) stay if their voice is still allowed. The rest are picked again.
  setVoicePool(ids, keep) {
    if (ids.length === this.voicePool.length && ids.every((id) => this.voicePool.includes(id))) return;
    this.voicePool = ids;
    this.voiceCast = this.voiceCast.filter(([text, id]) => ids.includes(id) && keep(text, id));
  }

  // A random pick from the voices used least, so they all get a turn, and never
  // the same one twice running unless it is the only one.
  voiceFor(text) {
    const known = this.voiceCast.find(([words]) => words === text);
    if (known) return known[1];
    const uses = new Map(this.voicePool.map((id) => [id, 0]));
    for (const [, id] of this.voiceCast) uses.set(id, uses.get(id) + 1);
    const last = this.voiceCast.at(-1)?.[1];
    const others = this.voicePool.filter((id) => id !== last || this.voicePool.length === 1);
    const least = Math.min(...others.map((id) => uses.get(id)));
    const spare = others.filter((id) => uses.get(id) === least);
    const picked = spare[randomInt(spare.length)];
    if (this.voiceCast.length >= MAX_CAST) this.voiceCast.shift();
    this.voiceCast.push([text, picked]);
    return picked;
  }

  // ---- players ----

  join(token, rawName) {
    const name = cleanText(rawName, 20);
    if (!name) return { error: 'Enter a name to join.' };
    const existing = this.playerByToken(token);
    const clash = this.players.some((p) => p !== existing && p.name.toLowerCase() === name.toLowerCase());
    if (clash) return { error: `Someone is already called ${name}. Try another name.` };
    if (existing) {
      existing.name = name;
      if (this.winner?.id === existing.id) this.winner.name = name;
      return { player: existing };
    }
    if (this.players.length >= MAX_PLAYERS) return { error: 'This quiz is full.' };
    const used = new Set(this.players.map((p) => p.colour));
    const colour = COLOURS.find((c) => !used.has(c)) ?? COLOURS[this.players.length % COLOURS.length];
    const player = { id: newId(), token, name, colour, score: 0, roundScore: 0, photo: null, avatar: null, buzzer: this.spareBuzzer() };
    this.players.push(player);
    return { player };
  }

  playerByToken(token) {
    return token ? this.players.find((p) => p.token === token) : undefined;
  }

  // Everyone starts with a buzzer nobody else has. Null once they have run out.
  spareBuzzer() {
    const taken = new Set(this.players.map((p) => p.buzzer));
    const spare = BUZZERS.filter((b) => !taken.has(b.id));
    return spare.length ? spare[randomInt(spare.length)].id : null;
  }

  // First come, first served: a buzzer belongs to one player at a time.
  chooseBuzzer(playerId, buzzer) {
    const player = this.players.find((p) => p.id === playerId);
    if (!player || !buzzerById(buzzer) || this.players.some((p) => p.buzzer === buzzer)) return false;
    player.buzzer = buzzer;
    return true;
  }

  removePlayer(id, now, isConnected) {
    this.players = this.players.filter((p) => p.id !== id);
    this.buzzes = this.buzzes.filter((b) => b.id !== id);
    if (this.phase === 'locked' && this.winner?.id === id) this.markWrong(now, isConnected);
  }

  adjustScore(id, delta) {
    const player = this.players.find((p) => p.id === id);
    if (player && (delta === 1 || delta === -1)) {
      player.score += delta;
      player.roundScore += delta;
    }
  }

  // ---- rounds ----

  get round() {
    return this.rounds.find((r) => r.id === this.roundId);
  }

  // A question is being played, so nothing else may start.
  get busy() {
    return ['reading', 'open', 'locked'].includes(this.phase);
  }

  roundTitle(round) {
    return round.name || `Round ${this.rounds.indexOf(round) + 1}`;
  }

  // The one to play next: the first from the lobby, otherwise the one after this.
  nextRound() {
    return this.phase === 'lobby' ? this.round : this.rounds[this.rounds.indexOf(this.round) + 1];
  }

  addRound(name) {
    if (this.rounds.length >= MAX_ROUNDS) return undefined;
    const round = newRound(name);
    this.rounds.push(round);
    return round;
  }

  renameRound(id, name) {
    const round = this.rounds.find((r) => r.id === id);
    if (round) round.name = cleanText(name, 40);
  }

  // Positions count from 1, and anything past the end means last.
  moveRound(id, position) {
    const round = this.rounds.find((r) => r.id === id);
    if (!round) return;
    this.rounds = this.rounds.filter((r) => r !== round);
    this.rounds.splice(position - 1, 0, round);
    if (this.phase === 'lobby') this.roundId = this.rounds[0].id; // still starts with the first
  }

  // The round being played has to stay, and so does the last one.
  removeRound(id) {
    const playing = id === this.roundId && this.phase !== 'lobby' && this.phase !== 'finished';
    if (playing || this.rounds.length === 1) return;
    this.rounds = this.rounds.filter((r) => r.id !== id);
    if (!this.round) this.roundId = this.rounds[0].id;
  }

  // Points in this round start again from zero; the overall score carries on.
  enterRound(round) {
    this.roundId = round.id;
    round.asked = 0;
    for (const p of this.players) p.roundScore = 0;
  }

  startRound(id) {
    const round = id ? this.rounds.find((r) => r.id === id) : this.nextRound();
    if (this.busy || !round) return;
    this.enterRound(round);
    for (const q of round.questions) q.asked = false;
    this.current = null;
    this.winner = null;
    this.lockedOut = [];
    this.phase = 'intro';
  }

  finishRound() {
    if (this.phase === 'result') this.phase = 'roundEnd';
  }

  // ---- questions ----

  get allQuestions() {
    return this.rounds.flatMap((r) => r.questions);
  }

  addQuestion(rawText, rawAnswer, roundId, rawHint) {
    const text = cleanText(rawText, 300);
    if (!text || this.allQuestions.length >= MAX_QUESTIONS) return;
    const round = this.rounds.find((r) => r.id === roundId) ?? this.rounds.at(-1);
    round.questions.push({ id: newId(), text, answer: cleanText(rawAnswer, 200), hint: cleanText(rawHint, 200), asked: false });
  }

  // Each question may name its round, which is created if there isn't one.
  addQuestions(list, roundId) {
    if (!Array.isArray(list)) return;
    for (const q of list.slice(0, MAX_QUESTIONS)) {
      this.addQuestion(q?.text, q?.answer, this.roundNamed(q?.round)?.id ?? roundId, q?.hint);
    }
  }

  roundNamed(rawName) {
    const name = cleanText(rawName, 40);
    if (!name) return undefined;
    const found = this.rounds.find((r) => this.roundTitle(r).toLowerCase() === name.toLowerCase());
    if (found) return found;
    // The blank round every quiz starts with is there to be used first.
    const blank = this.rounds.find((r) => !r.name && !r.questions.length && !r.asked);
    if (!blank) return this.addRound(name);
    blank.name = name;
    return blank;
  }

  // Anything left undefined stays as it is. A question on screen is a copy, so
  // it does not change under the players.
  editQuestion(id, { text, answer, hint }) {
    const question = this.allQuestions.find((q) => q.id === id);
    if (!question) return;
    if (text !== undefined) question.text = cleanText(text, 300) || question.text;
    if (answer !== undefined) question.answer = cleanText(answer, 200);
    if (hint !== undefined) question.hint = cleanText(hint, 200);
  }

  // To the end of the round unless given a position, counting from 1.
  moveQuestion(id, roundId, position = Infinity) {
    const question = this.allQuestions.find((q) => q.id === id);
    const round = this.rounds.find((r) => r.id === roundId);
    if (!question || !round) return;
    this.removeQuestion(id);
    round.questions.splice(position - 1, 0, question);
  }

  removeQuestion(id) {
    for (const r of this.rounds) r.questions = r.questions.filter((q) => q.id !== id);
  }

  clearQuestions() {
    if (this.busy) return;
    this.rounds = [newRound()];
    this.roundId = this.rounds[0].id;
  }

  nextQuestion() {
    return this.round.questions.find((q) => !q.asked);
  }

  // ---- a question ----

  // Starts the given question, else the next unasked one, else an unwritten
  // question the quiz master is reading out loud. With `readFirst`, a written
  // question is read out before the buzzers open.
  start(now, questionId, { readFirst = false } = {}) {
    if (this.busy) return;
    const question = questionId
      ? this.allQuestions.find((q) => q.id === questionId)
      : this.nextQuestion();
    if (questionId && !question) return;
    if (question) {
      const round = this.rounds.find((r) => r.questions.includes(question));
      if (round.id !== this.roundId) this.enterRound(round);
      question.asked = true;
    }
    this.round.asked += 1;
    this.current = { text: question?.text ?? '', answer: question?.answer ?? '', hint: question?.hint ?? '', hinted: false };
    this.asked += 1;
    this.lockedOut = [];
    this.winner = null;
    this.buzzes = [];
    if (readFirst && question) this.phase = 'reading';
    else this.open(now);
  }

  finishReading(now) {
    if (this.phase === 'reading') this.open(now);
  }

  // Shows the hint to everyone, for the rest of the question. Not while someone
  // is answering, as it would help them alone.
  showHint() {
    if (this.phase === 'open' && this.current.hint) this.current.hinted = true;
  }

  open(now) {
    this.phase = 'open';
    this.turn += 1;
    this.openedAt = now;
    this.buzzes = [];
    this.winner = null;
  }

  // Buzzing stays possible once someone has won, to see who was next. It cannot
  // change the winner.
  canBuzz(playerId) {
    return (
      (this.phase === 'open' || (this.phase === 'locked' && this.openedAt !== null)) &&
      !this.lockedOut.includes(playerId) &&
      !this.buzzes.some((b) => b.id === playerId)
    );
  }

  // Players are ranked on reaction time, not arrival time: the "go" message and
  // the buzz both cross the network, so one round trip is subtracted. The round
  // trip is measured by the server; nothing the phone claims is trusted.
  buzz(playerId, turn, now, rtt) {
    if (turn !== this.turn || !this.canBuzz(playerId)) return false;
    if (!this.players.some((p) => p.id === playerId)) return false;
    this.buzzes.push({ id: playerId, ms: Math.max(0, now - this.openedAt - compensation(rtt)) });
    return true;
  }

  // How long a faster buzz could still be in flight, given the round trips of
  // everyone who has yet to buzz.
  settleDelay(rtts) {
    return Math.max(0, ...rtts.map(compensation));
  }

  settle(turn) {
    if (this.phase !== 'open' || turn !== this.turn || !this.buzzes.length) return false;
    const best = this.buzzes.reduce((a, b) => (b.ms < a.ms ? b : a));
    const { id, name, colour, buzzer } = this.players.find((p) => p.id === best.id);
    this.winner = { id, name, colour, buzzer, ms: tenths(best.ms) };
    this.phase = 'locked';
    return true;
  }

  // Everyone who has buzzed, fastest first. The winner is settled, so stays on top
  // even if a slow connection later turns out to have been quicker.
  leaderboard() {
    if (!this.winner) return [];
    const won = (b) => b.id === this.winner.id;
    return this.buzzes
      .toSorted((a, b) => won(b) - won(a) || a.ms - b.ms)
      .map(({ id, ms }) => {
        const { name, colour, photo, avatar } = this.players.find((p) => p.id === id);
        return { id, name, colour, photo, avatar, ms: tenths(ms) };
      });
  }

  markCorrect() {
    if (this.phase !== 'locked') return;
    this.lockedOut = [];
    this.adjustScore(this.winner.id, 1);
    this.phase = 'result';
  }

  // Wrong answer: that player sits out and the buzzers open for everyone else.
  markWrong(now, isConnected) {
    if (this.phase !== 'locked') return;
    this.lockedOut.push(this.winner.id);
    const someoneLeft = this.players.some((p) => !this.lockedOut.includes(p.id) && isConnected(p.id));
    if (someoneLeft) this.open(now);
    else this.close();
  }

  // Ends the question with nobody scoring.
  close() {
    if (!this.busy) return;
    this.phase = 'result';
    this.winner = null;
    this.lockedOut = [];
    this.buzzes = [];
  }

  finish() {
    if (!this.busy) this.phase = 'finished';
  }

  // Same players, same questions, scores back to zero.
  restart() {
    this.phase = 'lobby';
    this.asked = 0;
    this.roundId = this.rounds[0].id;
    this.current = null;
    this.winner = null;
    this.lockedOut = [];
    this.buzzes = [];
    for (const p of this.players) p.score = p.roundScore = 0;
    for (const round of this.rounds) {
      round.asked = 0;
      for (const q of round.questions) q.asked = false;
    }
  }

  // ---- what each screen is allowed to see ----

  view(role, { playerId, isConnected }) {
    const pictureOf = (id) => {
      const { photo = null, avatar = null } = this.players.find((p) => p.id === id) ?? {};
      return { photo, avatar };
    };
    const base = {
      code: this.code,
      title: this.title,
      theme: this.theme,
      phase: this.phase,
      turn: this.turn,
      asked: this.asked,
      round: {
        title: this.roundTitle(this.round),
        named: Boolean(this.round.name),
        number: this.rounds.indexOf(this.round) + 1,
        total: this.rounds.length,
        asked: this.round.asked,
        questions: this.round.questions.length,
      },
      winner: this.winner && { ...this.winner, ...pictureOf(this.winner.id) },
    };
    const question = this.current?.text ?? '';
    // Only the quiz master sees the answer before the question ends.
    const answer = role === 'host' || this.phase === 'result' ? (this.current?.answer ?? '') : '';
    const hinted = Boolean(this.busy && this.current?.hinted);
    const hint = role === 'host' || hinted ? (this.current?.hint ?? '') : '';
    if (role === 'player') {
      const me = this.players.find((p) => p.id === playerId);
      if (!me) return { ...base, me: null };
      const place = this.leaderboard().findIndex((b) => b.id === me.id) + 1;
      const rank = this.players.filter((p) => p.score > me.score).length + 1;
      return {
        ...base,
        question,
        answer,
        hint,
        me: { name: me.name, colour: me.colour, photo: me.photo, avatar: me.avatar, buzzer: me.buzzer, score: me.score, roundScore: me.roundScore, rank, won: this.winner?.id === me.id },
        buzz: place ? { place, ms: this.leaderboard()[place - 1].ms } : null,
        taken: Object.fromEntries(this.players.filter((p) => p !== me && p.buzzer).map((p) => [p.buzzer, p.name])),
        canBuzz: this.canBuzz(me.id),
        lockedOut: this.lockedOut.includes(me.id),
      };
    }
    const players = this.players
      .map(({ id, name, colour, score, roundScore, photo, avatar, buzzer }) => ({
        id, name, colour, score, roundScore, photo, avatar, buzzer, connected: isConnected(id), lockedOut: this.lockedOut.includes(id),
      }))
      .sort((a, b) => b.score - a.score);
    const view = { ...base, players, question, answer, hint, leaderboard: this.leaderboard() };
    if (role !== 'host') return view;
    return {
      ...view,
      hinted,
      roundId: this.roundId,
      nextRoundId: this.nextRound()?.id ?? null,
      rounds: this.rounds.map((r) => ({ ...r, title: this.roundTitle(r) })),
    };
  }

  // ---- persistence ----

  toJSON() {
    return { ...this };
  }

  static from(data, now) {
    const { questions, round: oldTurn, ...rest } = data;
    const quiz = Object.assign(new Quiz(data), rest);
    if (!data.rounds) { // saved before quizzes had rounds
      quiz.turn = oldTurn ?? 0;
      quiz.round.questions = questions ?? [];
      quiz.round.asked = quiz.asked;
      for (const p of quiz.players) p.roundScore = p.score;
    }
    // Saved before buzzers had sounds, or with one that has since been dropped.
    for (const p of quiz.players) if (!buzzerById(p.buzzer)) p.buzzer = quiz.spareBuzzer();
    // The clock restarted with the process, so a live question begins again.
    // Nothing is reading it out any more, so one of those opens too.
    if (quiz.phase === 'open' || quiz.phase === 'reading') quiz.open(now);
    // Nor can a late buzz be timed any more.
    else quiz.openedAt = null;
    return quiz;
  }
}
