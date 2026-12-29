// The rules of the game. No I/O and no clocks: callers pass `now` (monotonic ms).
import { randomBytes, randomInt } from 'node:crypto';
import { BUZZERS, buzzerById } from './public/buzzers.js';
import { THEMES } from './public/themes.js';

// The most network delay we will credit back to a player.
export const MAX_COMPENSATION_MS = 250;
export const MAX_PLAYERS = 200;
export const MAX_QUESTIONS = 200;

const COLOURS = ['#f1f2ff', '#ff8fab', '#5ce1e6', '#b8f35d', '#ffa552', '#c8b6ff', '#7ae7b9', '#ff9b85'];

export const cleanText = (value, max) =>
  typeof value === 'string'
    ? [...value.replace(/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]+/gu, ' ').replace(/\s+/g, ' ').trim()].slice(0, max).join('')
    : '';

const newId = () => randomBytes(6).toString('base64url');
const compensation = (rtt) => Math.min(Math.max(rtt || 0, 0), MAX_COMPENSATION_MS);

export class Quiz {
  constructor({ code, hostKey, title }) {
    this.code = code;
    this.hostKey = hostKey;
    this.title = title;
    this.players = []; // { id, token, name, colour, score, photo, avatar, buzzer }, with a photo or an avatar but never both
    this.questions = []; // { id, text, answer, asked }
    this.phase = 'lobby'; // lobby | open | locked | result | finished
    this.round = 0; // goes up every time buzzers open, so stale buzzes can be ignored
    this.asked = 0;
    this.current = null; // { text, answer }
    this.lockedOut = []; // player ids that already got this question wrong
    this.winner = null; // { id, name, colour, ms, buzzer }
    this.buzzes = [];
    this.voice = null; // { id, delivery, pace } when questions are read out
    this.theme = 'classic'; // how the TV looks, one of THEMES
    this.openedAt = 0;
    this.updatedAt = Date.now();
  }

  setTheme(theme) {
    if (typeof theme === 'string' && Object.hasOwn(THEMES, theme)) this.theme = theme;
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
    const player = { id: newId(), token, name, colour, score: 0, photo: null, avatar: null, buzzer: this.spareBuzzer() };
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

  removePlayer(id, isConnected) {
    this.players = this.players.filter((p) => p.id !== id);
    this.buzzes = this.buzzes.filter((b) => b.id !== id);
    if (this.phase === 'locked' && this.winner?.id === id) this.markWrong(0, isConnected);
  }

  adjustScore(id, delta) {
    const player = this.players.find((p) => p.id === id);
    if (player && (delta === 1 || delta === -1)) player.score += delta;
  }

  // ---- questions ----

  addQuestion(rawText, rawAnswer) {
    const text = cleanText(rawText, 300);
    if (!text || this.questions.length >= MAX_QUESTIONS) return;
    this.questions.push({ id: newId(), text, answer: cleanText(rawAnswer, 200), asked: false });
  }

  addQuestions(list) {
    if (!Array.isArray(list)) return;
    for (const q of list.slice(0, MAX_QUESTIONS)) this.addQuestion(q?.text, q?.answer);
  }

  clearQuestions() {
    this.questions = [];
  }

  removeQuestion(id) {
    this.questions = this.questions.filter((q) => q.id !== id);
  }

  nextQuestion() {
    return this.questions.find((q) => !q.asked);
  }

  // ---- a round ----

  // Starts the given question, else the next unasked one, else an unwritten
  // question the quiz master is reading out loud.
  start(now, questionId) {
    if (this.phase === 'open' || this.phase === 'locked') return;
    const question = questionId
      ? this.questions.find((q) => q.id === questionId)
      : this.nextQuestion();
    if (questionId && !question) return;
    if (question) question.asked = true;
    this.current = { text: question?.text ?? '', answer: question?.answer ?? '' };
    this.asked += 1;
    this.lockedOut = [];
    this.open(now);
  }

  open(now) {
    this.phase = 'open';
    this.round += 1;
    this.openedAt = now;
    this.buzzes = [];
    this.winner = null;
  }

  canBuzz(playerId) {
    return (
      this.phase === 'open' &&
      !this.lockedOut.includes(playerId) &&
      !this.buzzes.some((b) => b.id === playerId)
    );
  }

  // Players are ranked on reaction time, not arrival time: the "go" message and
  // the buzz both cross the network, so one round trip is subtracted. The round
  // trip is measured by the server; nothing the phone claims is trusted.
  buzz(playerId, round, now, rtt) {
    if (round !== this.round || !this.canBuzz(playerId)) return false;
    if (!this.players.some((p) => p.id === playerId)) return false;
    this.buzzes.push({ id: playerId, ms: Math.max(0, now - this.openedAt - compensation(rtt)) });
    return true;
  }

  // How long a faster buzz could still be in flight, given the round trips of
  // everyone who has yet to buzz.
  settleDelay(rtts) {
    return Math.max(0, ...rtts.map(compensation));
  }

  settle(round) {
    if (this.phase !== 'open' || round !== this.round || !this.buzzes.length) return false;
    const best = this.buzzes.reduce((a, b) => (b.ms < a.ms ? b : a));
    const { id, name, colour, buzzer } = this.players.find((p) => p.id === best.id);
    this.winner = { id, name, colour, buzzer, ms: Math.round(best.ms) };
    this.phase = 'locked';
    return true;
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
    if (this.phase !== 'open' && this.phase !== 'locked') return;
    this.phase = 'result';
    this.winner = null;
    this.lockedOut = [];
    this.buzzes = [];
  }

  finish() {
    if (this.phase === 'lobby' || this.phase === 'result') this.phase = 'finished';
  }

  // Same players, same questions, scores back to zero.
  restart() {
    this.phase = 'lobby';
    this.asked = 0;
    this.current = null;
    this.winner = null;
    this.lockedOut = [];
    this.buzzes = [];
    for (const p of this.players) p.score = 0;
    for (const q of this.questions) q.asked = false;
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
      round: this.round,
      asked: this.asked,
      winner: this.winner && { ...this.winner, ...pictureOf(this.winner.id) },
    };
    const question = this.current?.text ?? '';
    // Only the quiz master sees the answer before the question ends.
    const answer = role === 'host' || this.phase === 'result' ? (this.current?.answer ?? '') : '';
    if (role === 'player') {
      const me = this.players.find((p) => p.id === playerId);
      if (!me) return { ...base, me: null };
      const rank = this.players.filter((p) => p.score > me.score).length + 1;
      return {
        ...base,
        question,
        answer,
        me: { name: me.name, colour: me.colour, photo: me.photo, avatar: me.avatar, buzzer: me.buzzer, score: me.score, rank, won: this.winner?.id === me.id },
        taken: Object.fromEntries(this.players.filter((p) => p !== me && p.buzzer).map((p) => [p.buzzer, p.name])),
        canBuzz: this.canBuzz(me.id),
        lockedOut: this.lockedOut.includes(me.id),
      };
    }
    const players = this.players
      .map(({ id, name, colour, score, photo, avatar, buzzer }) => ({
        id, name, colour, score, photo, avatar, buzzer, connected: isConnected(id), lockedOut: this.lockedOut.includes(id),
      }))
      .sort((a, b) => b.score - a.score);
    const view = { ...base, players, question, answer };
    return role === 'host' ? { ...view, questions: this.questions } : view;
  }

  // ---- persistence ----

  toJSON() {
    return { ...this };
  }

  static from(data, now) {
    const quiz = Object.assign(new Quiz(data), data);
    // Saved before buzzers had sounds, or with one that has since been dropped.
    for (const p of quiz.players) if (!buzzerById(p.buzzer)) p.buzzer = quiz.spareBuzzer();
    // The clock restarted with the process, so a live round begins again.
    if (quiz.phase === 'open') quiz.open(now);
    return quiz;
  }
}
