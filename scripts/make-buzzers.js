// Records the buzzer noises with ElevenLabs sound effects into public/buzzers.
// Only needed when adding or changing a noise: the recordings are in git.
//
//   ELEVENLABS_API_KEY=... npm run buzzers              make any that are missing
//   ELEVENLABS_API_KEY=... npm run buzzers -- cow dog   make these again
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { BUZZERS, buzzerById } from '../public/buzzers.js';

const AT_ONCE = 3;
const dir = fileURLToPath(new URL('../public/buzzers/', import.meta.url));
const apiKey = process.env.ELEVENLABS_API_KEY;

// id: [seconds, what to record]
const PROMPTS = {
  classic: [1.2, 'Loud quiz show contestant buzzer, one long flat electronic buzz tone'],
  wrong: [1.5, 'Game show wrong answer buzzer, two low harsh electric honks'],
  ding: [1.5, 'Single bright ding of a brass hotel reception desk bell'],
  'ding-dong': [2, 'Classic two-note ding dong house door chime'],
  'triple-beep': [1, 'Three quick loud electronic beeps from a quiz timer'],
  'time-up': [1.8, 'Game show time is up alarm, urgent rapid electronic buzzing'],
  tada: [2, 'Triumphant brass orchestra ta-da flourish, two chords'],
  jackpot: [2.5, 'Casino slot machine jackpot, ringing bells and coins pouring out'],
  'air-horn': [1.8, 'Loud stadium air horn, short blast, short blast, long blast'],
  'car-horn': [1.2, 'Angry car driver honking the horn twice, close up'],
  'clown-horn': [1, 'Old rubber bulb clown horn, honk honk, close up'],
  'ship-horn': [2.8, 'Huge deep ocean liner ship horn, one powerful blast'],
  train: [2.5, 'Steam locomotive whistle, two loud blasts with hissing steam'],
  'bike-bell': [1.2, 'Bicycle bell ringing, ring ring, close up'],
  siren: [2.5, 'American police car siren wailing, close up'],
  'nee-naw': [2.4, 'European ambulance siren alternating between two electronic tones, high low high low, no voices'],
  'red-alert': [2.2, 'Spaceship red alert klaxon, urgent repeating alarm'],
  'alarm-clock': [1.8, 'Old mechanical twin bell alarm clock ringing loudly'],
  vuvuzela: [1.8, 'Single vuvuzela horn blown loudly, football fan, close up'],
  duck: [1.4, 'A real duck quacking loudly three times, close up, clean recording'],
  cow: [2.2, 'A real cow mooing once, loud and long, close up, clean recording'],
  cat: [1.4, 'A real cat giving one loud demanding meow, close up, clean recording'],
  dog: [1.3, 'A real large dog barking twice, loud, close up, clean recording'],
  sheep: [1.6, 'A real sheep bleating baa once, loud, close up, clean recording'],
  rooster: [2.5, 'A real rooster crowing cock-a-doodle-doo once, loud, close up, clean recording'],
  frog: [1.4, 'A real frog croaking ribbit twice, close up, clean recording'],
  owl: [2.4, 'A real tawny owl hooting, close up, quiet night, clean recording'],
  songbird: [1.8, 'A real songbird chirping a bright cheerful melody, close up, clean recording'],
  elephant: [2.4, 'Elephant trumpeting'],
  lion: [2.6, 'A real lion giving one huge powerful roar, close up, clean recording'],
  monkey: [2.2, 'Chimpanzee hooting and screaming'],
  bee: [1.8, 'An angry bee buzzing around right next to the microphone'],
  boing: [1.2, 'Cartoon spring boing, wobbling metal ruler twang'],
  'slide-up': [1.2, 'Slide whistle sliding up from low to high, cartoon'],
  'slide-down': [1.3, 'Slide whistle sliding down from high to low, cartoon falling'],
  pop: [0.5, 'Single loud cork pop out of a bottle'],
  raspberry: [1.3, 'Person blowing a wet raspberry with their tongue, comedic, close up'],
  whoopee: [1.4, 'Whoopee cushion, long rude comedic fart noise'],
  'squeaky-toy': [1, 'Rubber dog toy being squeezed twice, squeak squeak, close up'],
  'sad-trombone': [3, 'Solo trombone with plunger mute playing four descending sad notes, comedy failure, brass instrument'],
  bubbles: [1.6, 'Bubbles blown through a straw into a glass of water, close up'],
  'wind-up': [1.8, 'Cartoon character winding up to run, feet spinning faster and faster, then zooming off'],
  splat: [1, 'Splat'],
  coin: [1, 'Retro 8-bit arcade game coin pickup chime'],
  'power-up': [1.4, 'Retro 8-bit arcade game power up, rising arpeggio'],
  'game-over': [2.3, 'Retro 8-bit arcade game over jingle, descending sad notes'],
  jump: [0.8, 'Retro platform video game jump, quick rising square wave sweep, loud'],
  laser: [1.2, 'Science fiction ray gun firing three times, descending electronic zaps, retro space movie'],
  explosion: [2.4, 'Massive cinematic explosion with deep bass boom and debris'],
  teleport: [1.6, 'Science fiction teleporter beam, shimmering energy whoosh'],
  'level-up': [1.8, 'Video game level up fanfare, bright and triumphant'],
  fanfare: [2.5, 'Royal trumpets playing a short heraldic fanfare'],
  'orchestra-hit': [1.4, 'Full orchestra playing one dramatic staccato stab in a concert hall'],
  'rock-chord': [2.2, 'Distorted electric guitar, one huge power chord ringing out'],
  harp: [2.2, 'Concert harp glissando sweeping upwards, magical'],
  'church-bell': [2.8, 'Large church bell tolling once, close up'],
  'steel-drum': [2, 'Caribbean steel drum playing a short happy phrase'],
  organ: [2.8, 'Haunted house pipe organ playing a dramatic minor chord'],
  disco: [2, 'Seventies disco music hit, funky wah guitar, string stab and drums'],
  bagpipes: [2.6, 'Scottish bagpipes playing a short loud phrase'],
  rimshot: [1.8, 'Comedy drum kit rimshot, ba-dum tss, after a joke'],
  drumroll: [2.5, 'Snare drum roll ending in a cymbal crash'],
  gong: [3, 'Large Chinese gong struck hard once'],
  bongos: [1.6, 'Bongo drums playing a quick lively fill'],
  cowbell: [1.2, 'Cowbell hit hard three times with a drumstick, close up'],
  whip: [0.9, 'Single sharp whip crack with a whoosh before it'],
  anvil: [1.5, 'Blacksmith hammer striking an anvil twice, ringing metal'],
  glass: [1.6, 'Large glass window smashing, shards falling on a hard floor'],
  phone: [2.2, 'Old rotary telephone bell ringing, British double ring'],
  doorbell: [1.3, 'Harsh low electric buzzer of an apartment building door entry system, continuous buzz'],
  cuckoo: [2.2, 'A cuckoo bird calling twice in the woods'],
  'cash-register': [1.5, 'Old cash register, ka-ching, bell and drawer opening'],
  microwave: [2.2, 'Microwave oven finished, three loud beeps'],
  typewriter: [2, 'Old typewriter keys clacking quickly, then the carriage return bell'],
  kettle: [2.2, 'Stovetop kettle whistling loudly as it boils'],
  flush: [3, 'Toilet flushing, close up'],
  ufo: [2.2, 'Flying saucer hovering, 1950s science fiction movie, wobbling electronic warble'],
  theremin: [2.4, 'Spooky ghost wailing wooooo, haunted house'],
  robot: [1.6, 'Cute robot chattering in electronic beeps and whirrs'],
  computer: [1.8, 'Robot computer beeps, science fiction control panel'],
  warp: [2.4, 'Starship charging up and jumping to warp speed, whoosh and boom'],
  magic: [2, 'Magic wand spell, sparkling twinkling chimes'],
};

async function record(id, attempt = 0) {
  const [seconds, text] = PROMPTS[id];
  const res = await fetch('https://api.elevenlabs.io/v1/sound-generation?output_format=mp3_44100_128', {
    method: 'POST',
    headers: { 'xi-api-key': apiKey, 'content-type': 'application/json' },
    body: JSON.stringify({ text, duration_seconds: seconds, prompt_influence: 0.6, model_id: 'eleven_text_to_sound_v3' }),
    signal: AbortSignal.timeout(90_000),
  });
  if ((res.status === 429 || res.status >= 500) && attempt < 5) {
    await sleep(2000 * 2 ** attempt);
    return record(id, attempt + 1);
  }
  if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 300)}`);
  const file = path.join(dir, `${id}.mp3`);
  writeFileSync(`${file}.tmp`, Buffer.from(await res.arrayBuffer()));
  renameSync(`${file}.tmp`, file);
  return undefined;
}

const asked = process.argv.slice(2);
const unknown = asked.filter((id) => !buzzerById(id));
const unwritten = BUZZERS.filter((b) => !PROMPTS[b.id]).map((b) => b.id);
if (!apiKey) throw new Error('Set ELEVENLABS_API_KEY.');
if (unknown.length) throw new Error(`No such buzzer: ${unknown.join(', ')}`);
if (unwritten.length) throw new Error(`Write a prompt for: ${unwritten.join(', ')}`);

mkdirSync(dir, { recursive: true });
const queue = asked.length ? [...asked] : BUZZERS.map((b) => b.id).filter((id) => !existsSync(path.join(dir, `${id}.mp3`)));
console.log(`Recording ${queue.length} (${queue.reduce((sum, id) => sum + PROMPTS[id][0], 0).toFixed(0)} seconds of audio)`);
await Promise.all(Array.from({ length: AT_ONCE }, async () => {
  for (let id = queue.shift(); id; id = queue.shift()) {
    try {
      await record(id);
      console.log(`  ${id}`);
    } catch (error) {
      console.error(`  ${id} failed: ${error.message}`);
      process.exitCode = 1;
    }
  }
}));
