// Reads questions out using ElevenLabs. The API key stays on the server: screens
// only ever get the finished audio.
import { createHash } from 'node:crypto';

const MAX_CLIPS = 300; // roughly 40 MB of short questions
const VOICES_TTL_MS = 10 * 60 * 1000;
const RETRY_AFTER_MS = 30 * 1000;

// How a question can be delivered. Eleven v3 and v4 take directions as [tags].
export const DELIVERIES = {
  plain: { label: 'Natural', tag: '' },
  host: { label: 'Game show host', tag: '[energetic game show host]' },
  excited: { label: 'Excited', tag: '[excited]' },
  dramatic: { label: 'Dramatic', tag: '[dramatic, suspenseful]' },
  calm: { label: 'Calm and warm', tag: '[calm, warm]' },
  mischievous: { label: 'Mischievous', tag: '[mischievously]' },
  sarcastic: { label: 'Sarcastic', tag: '[sarcastic]' },
  whisper: { label: 'Whispered', tag: '[whispers]' },
};
export const PACES = {
  slow: { label: 'Slow', speed: 0.85 },
  normal: { label: 'Normal', speed: 1 },
  fast: { label: 'Fast', speed: 1.15 },
};

// Returns a clean voice choice, or null for "do not read questions out".
export function cleanChoice(choice) {
  if (!choice || typeof choice.id !== 'string' || !/^\w{8,64}$/.test(choice.id)) return null;
  return {
    id: choice.id,
    delivery: Object.hasOwn(DELIVERIES, choice.delivery) ? choice.delivery : 'plain',
    pace: Object.hasOwn(PACES, choice.pace) ? choice.pace : 'normal',
  };
}

export function createVoice({
  apiKey, model = 'eleven_v4', dailyCharacters = 20_000, baseUrl = 'https://api.elevenlabs.io',
}) {
  const clips = new Map(); // id -> { promise, bytes, failedAt }, oldest first
  let voiceList;
  let today;
  let used = 0;

  async function call(path, options = {}) {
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
    } while (token && found.length < 500);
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
      body: JSON.stringify({ text, model_id: model, voice_settings: { speed: PACES[choice.pace].speed } }),
    });
    return Buffer.from(await res.arrayBuffer());
  }

  // Resolves with the id of a clip. The same words in the same voice are only
  // ever paid for once, however often they are replayed.
  async function speak(question, choice, { retry = false } = {}) {
    const text = `${DELIVERIES[choice.delivery].tag} ${question}`.trim();
    const id = createHash('sha256').update(JSON.stringify([text, choice.id, choice.pace, model])).digest('base64url').slice(0, 32);
    let clip = clips.get(id);
    if (clip?.failedAt && (retry || Date.now() - clip.failedAt > RETRY_AFTER_MS)) clip = undefined;
    clips.delete(id);
    if (!clip) {
      clip = {};
      clip.promise = generate(text, choice).then(
        (bytes) => { clip.bytes = bytes; },
        (error) => { clip.failedAt = Date.now(); throw error; },
      );
    }
    clips.set(id, clip); // most recently used goes last
    while (clips.size > MAX_CLIPS) clips.delete(clips.keys().next().value);
    await clip.promise;
    return id;
  }

  return { voices, speak, clip: (id) => clips.get(id)?.bytes };
}
