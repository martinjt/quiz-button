// Reads questions out using ElevenLabs. The API key stays on the server: screens
// only ever get the finished audio.
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const MAX_CLIPS = 1000; // five full quizzes, roughly 130 MB of short questions
const VOICES_TTL_MS = 10 * 60 * 1000;
const RETRY_AFTER_MS = 30 * 1000;
const BUSY_RETRIES = 4;
const MAX_VOICES = 500;

// How a question can be delivered. Eleven v3 and v4 take directions as [tags].
export const DELIVERIES = {
  quizmaster: { label: 'Quiz master', tag: '[cheerful, inquisitive quiz master]' },
  happy: { label: 'Happy', tag: '[happy, smiling]' },
  inquisitive: { label: 'Inquisitive', tag: '[curious, inquisitive]' },
  plain: { label: 'Natural', tag: '' },
  host: { label: 'Game show host', tag: '[energetic game show host]' },
  excited: { label: 'Excited', tag: '[excited]' },
  dramatic: { label: 'Dramatic', tag: '[dramatic, suspenseful]' },
  calm: { label: 'Calm and warm', tag: '[calm, warm]' },
  mischievous: { label: 'Mischievous', tag: '[mischievously]' },
  sarcastic: { label: 'Sarcastic', tag: '[sarcastic]' },
  whisper: { label: 'Whispered', tag: '[whispers]' },
};
// Pace is a tag too: Eleven v4 accepts the `speed` voice setting but ignores it.
export const PACES = {
  slow: { label: 'Slow', tag: '[slowly]' },
  normal: { label: 'Normal', tag: '' },
  fast: { label: 'Fast', tag: '[speaking quickly]' },
};

// Stands in for a voice id to give every question a different voice. Too short
// to be a real one.
export const RANDOM = 'random';
const isVoiceId = (id) => typeof id === 'string' && /^\w{8,64}$/.test(id);

// Returns a clean voice choice, or null for "do not read questions out".
export function cleanChoice(choice) {
  if (!choice || typeof choice.id !== 'string' || (choice.id !== RANDOM && !isVoiceId(choice.id))) return null;
  // The voices random may pick from. Left out when it can be any of them.
  const from = Array.isArray(choice.from) ? [...new Set(choice.from.slice(0, MAX_VOICES).filter(isVoiceId))] : [];
  return {
    id: choice.id,
    delivery: Object.hasOwn(DELIVERIES, choice.delivery) ? choice.delivery : 'plain',
    pace: Object.hasOwn(PACES, choice.pace) ? choice.pace : 'normal',
    ...(from.length && { from }),
  };
}

export function createVoice({
  apiKey, model = 'eleven_v4', dailyCharacters = 20_000, baseUrl = 'https://api.elevenlabs.io', dir,
  busyWaitMs = 500,
}) {
  const clips = new Map(); // key -> { id, bytes, pending, error, failedAt }, oldest first
  let voiceList;
  let today;
  let used = 0;

  async function call(path, options = {}, attempt = 0) {
    let res;
    try {
      res = await fetch(baseUrl + path, {
        ...options,
        headers: { 'xi-api-key': apiKey, ...options.headers },
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new Error('Could not reach ElevenLabs.');
    }
    if (res.ok) return res;
    // Plans only allow a few requests at once. Wait for a gap, longer each time,
    // and not in step with anything else that is waiting.
    if (res.status === 429 && attempt < BUSY_RETRIES) {
      await res.body?.cancel();
      await sleep(busyWaitMs * 2 ** attempt * (1 + Math.random() / 2));
      return call(path, options, attempt + 1);
    }
    const { detail } = await res.json().catch(() => ({}));
    const reason = typeof detail === 'string' ? detail : detail?.message ?? detail?.[0]?.msg;
    if (res.status === 401 && !reason) throw new Error('ElevenLabs did not accept the API key.');
    throw new Error(`ElevenLabs said: ${String(reason ?? `error ${res.status}`).slice(0, 200)}`);
  }

  async function fetchVoices() {
    const found = [];
    let token;
    do {
      const query = new URLSearchParams({ page_size: '100', sort: 'name', sort_direction: 'asc', ...(token && { next_page_token: token }) });
      const page = await (await call(`/v2/voices?${query}`)).json();
      for (const v of page.voices) {
        const about = [v.labels?.accent, v.labels?.gender, v.labels?.age].filter(Boolean).join(', ').replaceAll('_', ' ');
        found.push({ id: v.voice_id, name: v.name, about });
      }
      token = page.has_more ? page.next_page_token : undefined;
    } while (token && found.length < MAX_VOICES);
    return found;
  }

  function voices() {
    if (!voiceList || Date.now() - voiceList.at > VOICES_TTL_MS) {
      const entry = { at: Date.now(), promise: fetchVoices() };
      entry.promise.catch(() => { if (voiceList === entry) voiceList = undefined; });
      voiceList = entry;
    }
    return voiceList.promise;
  }

  function spend(characters) {
    const date = new Date().toISOString().slice(0, 10);
    if (date !== today) { today = date; used = 0; }
    if (used + characters > dailyCharacters) throw new Error('Today’s limit for reading questions out has been reached.');
    used += characters;
  }

  async function generate(text, choice) {
    spend(text.length);
    const res = await call(`/v1/text-to-speech/${choice.id}?output_format=mp3_44100_128`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, model_id: model }),
    });
    return Buffer.from(await res.arrayBuffer());
  }

  const textFor = (question, choice) =>
    [DELIVERIES[choice.delivery].tag, PACES[choice.pace].tag, question].filter(Boolean).join(' ');
  const keyFor = (text, choice) =>
    createHash('sha256').update(JSON.stringify([text, choice.id, choice.pace, model])).digest('base64url').slice(0, 32);

  // ---- the clips, each with its own file if there is somewhere to keep them ----

  const clipFile = (id) => path.join(dir, `${id}.mp3`);
  function loadClips() {
    mkdirSync(dir, { recursive: true });
    const found = readdirSync(dir)
      .map((name) => ({ name, at: statSync(path.join(dir, name)).mtimeMs }))
      .sort((a, b) => a.at - b.at);
    for (const { name } of found) {
      const id = /^([\w-]{41})\.mp3$/.exec(name)?.[1];
      if (!id) { rmSync(path.join(dir, name), { force: true }); continue; } // half written
      const key = id.slice(0, 32);
      forget(clips.get(key));
      clips.delete(key);
      clips.set(key, { id });
    }
  }
  function forget(clip) {
    if (!clip?.id || !dir) return;
    try {
      rmSync(clipFile(clip.id), { force: true });
    } catch (error) {
      console.error('Could not delete a clip:', error.message);
    }
  }
  function keep(clip, key, bytes) {
    // Every take has its own id, because browsers never ask for the same one twice.
    const id = `${key}_${randomBytes(6).toString('base64url')}`;
    let unsaved = bytes;
    if (dir) {
      try {
        writeFileSync(`${clipFile(id)}.tmp`, bytes);
        renameSync(`${clipFile(id)}.tmp`, clipFile(id));
        unsaved = undefined;
      } catch (error) {
        console.error('Could not save a clip:', error.message);
      }
    }
    forget(clip);
    clip.id = id;
    clip.bytes = unsaved;
  }
  if (dir) loadClips();

  // Resolves with the id of a clip. The same words in the same voice are only
  // paid for once, however often they are replayed, unless `fresh` asks for a
  // new take. The old take stays until the new one is ready.
  async function speak(question, choice, { retry = false, fresh = false } = {}) {
    const text = textFor(question, choice);
    const key = keyFor(text, choice);
    const clip = clips.get(key) ?? {};
    clips.delete(key);
    clips.set(key, clip); // most recently used goes last
    for (const [old, { pending }] of clips) {
      if (clips.size <= MAX_CLIPS) break;
      if (pending || old === key) continue;
      forget(clips.get(old));
      clips.delete(old);
    }
    if (clip.id && !fresh) return clip.id;
    if (!clip.pending) {
      if (clip.error && !fresh && !retry && Date.now() - clip.failedAt <= RETRY_AFTER_MS) throw clip.error;
      clip.error = undefined;
      clip.pending = generate(text, choice)
        .then((bytes) => keep(clip, key, bytes))
        .catch((error) => { clip.error = error; clip.failedAt = Date.now(); throw error; })
        .finally(() => { clip.pending = undefined; });
    }
    await clip.pending;
    return clip.id;
  }

  // What there is to hear for a question, without making anything.
  function status(question, choice) {
    const { id, pending, error } = clips.get(keyFor(textFor(question, choice), choice)) ?? {};
    return { id, making: Boolean(pending), error: error?.message };
  }

  function clip(id) {
    const found = clips.get(id?.slice(0, 32));
    if (!id || found?.id !== id) return undefined;
    if (found.bytes || !dir) return found.bytes;
    try {
      return readFileSync(clipFile(id));
    } catch {
      clips.delete(id.slice(0, 32)); // the file has gone, so it can be made again
      return undefined;
    }
  }

  return { voices, speak, status, clip };
}
