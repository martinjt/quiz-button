// Every buzzer noise. The recordings are in buzzers/, made by scripts/make-buzzers.js.
// The server imports this too, for the list; only browsers make sound.

// [id, name]. Ids are saved with each quiz.
const GROUPS = {
  'Game show': [
    ['classic', 'Classic buzzer'],
    ['wrong', 'Wrong answer'],
    ['ding', 'Ding'],
    ['ding-dong', 'Ding dong'],
    ['triple-beep', 'Triple beep'],
    ['time-up', 'Time’s up'],
    ['tada', 'Ta-da!'],
    ['jackpot', 'Jackpot'],
  ],
  'Horns and alarms': [
    ['air-horn', 'Air horn'],
    ['car-horn', 'Car horn'],
    ['clown-horn', 'Clown horn'],
    ['ship-horn', 'Ship’s horn'],
    ['train', 'Steam train'],
    ['bike-bell', 'Bicycle bell'],
    ['siren', 'Police siren'],
    ['nee-naw', 'Nee-naw'],
    ['red-alert', 'Red alert'],
    ['alarm-clock', 'Alarm clock'],
    ['vuvuzela', 'Vuvuzela'],
  ],
  Animals: [
    ['duck', 'Duck'],
    ['cow', 'Cow'],
    ['cat', 'Cat'],
    ['dog', 'Dog'],
    ['sheep', 'Sheep'],
    ['rooster', 'Cockerel'],
    ['frog', 'Frog'],
    ['owl', 'Owl'],
    ['songbird', 'Songbird'],
    ['elephant', 'Elephant'],
    ['lion', 'Lion'],
    ['monkey', 'Monkey'],
    ['bee', 'Angry bee'],
  ],
  Cartoon: [
    ['boing', 'Boing'],
    ['slide-up', 'Slide whistle up'],
    ['slide-down', 'Slide whistle down'],
    ['pop', 'Pop'],
    ['raspberry', 'Raspberry'],
    ['whoopee', 'Whoopee cushion'],
    ['squeaky-toy', 'Squeaky toy'],
    ['sad-trombone', 'Sad trombone'],
    ['bubbles', 'Bubbles'],
    ['wind-up', 'Spinning up'],
    ['splat', 'Splat'],
  ],
  'Video games': [
    ['coin', 'Coin'],
    ['power-up', 'Power up'],
    ['game-over', 'Game over'],
    ['jump', 'Jump'],
    ['laser', 'Laser'],
    ['explosion', 'Explosion'],
    ['teleport', 'Teleport'],
    ['level-up', 'Level up'],
  ],
  Musical: [
    ['fanfare', 'Trumpet fanfare'],
    ['orchestra-hit', 'Orchestra hit'],
    ['rock-chord', 'Power chord'],
    ['harp', 'Harp'],
    ['church-bell', 'Church bell'],
    ['steel-drum', 'Steel drum'],
    ['organ', 'Spooky organ'],
    ['disco', 'Disco stab'],
    ['bagpipes', 'Bagpipes'],
  ],
  'Drums and bangs': [
    ['rimshot', 'Ba-dum tss'],
    ['drumroll', 'Drum roll'],
    ['gong', 'Gong'],
    ['bongos', 'Bongos'],
    ['cowbell', 'More cowbell'],
    ['whip', 'Whip crack'],
    ['anvil', 'Anvil'],
    ['glass', 'Breaking glass'],
  ],
  'Around the house': [
    ['phone', 'Old telephone'],
    ['doorbell', 'Door buzzer'],
    ['cuckoo', 'Cuckoo clock'],
    ['cash-register', 'Cash register'],
    ['microwave', 'Microwave'],
    ['typewriter', 'Typewriter'],
    ['kettle', 'Boiling kettle'],
    ['flush', 'Toilet flush'],
  ],
  'Out of this world': [
    ['ufo', 'Flying saucer'],
    ['theremin', 'Ghost'],
    ['robot', 'Robot'],
    ['computer', 'Thinking computer'],
    ['warp', 'Warp speed'],
    ['magic', 'Magic wand'],
  ],
};

export const BUZZERS = Object.entries(GROUPS).flatMap(([group, list]) => list.map(([id, name]) => ({ id, name, group })));
const byId = new Map(BUZZERS.map((b) => [b.id, b]));
export const buzzerById = (id) => byId.get(id);

// ---- playing (browsers only) ----

// Fetched ahead, so the TV has nothing to wait for when someone buzzes. Recordings
// vary, so silence is cut from both ends and the loudness is evened out.
async function load(id, audio) {
  const res = await fetch(new URL(`./buzzers/${id}.mp3`, import.meta.url));
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const recording = await audio.decodeAudioData(await res.arrayBuffer());
  const rate = recording.sampleRate;
  const tracks = Array.from({ length: recording.numberOfChannels }, (_, i) => recording.getChannelData(i));
  const mono = tracks[0].map((_, i) => tracks.reduce((sum, track) => sum + track[i], 0) / tracks.length);
  const peak = mono.reduce((max, x) => Math.max(max, Math.abs(x)), 0);
  if (!peak) throw new Error('silent');
  const start = Math.max(0, mono.findIndex((x) => Math.abs(x) > peak * 0.05) - Math.round(rate * 0.005));
  const end = mono.findLastIndex((x) => Math.abs(x) > peak * 0.01) + 1;
  const data = mono.slice(start, end);
  const power = data.reduce((sum, x) => sum + x * x, 0) / data.length;
  const gain = Math.min(0.9 / peak, 0.2 / Math.sqrt(power));
  const fadeIn = rate * 0.003; // no clicks where it was cut
  const fadeOut = rate * 0.03;
  const buffer = audio.createBuffer(1, data.length, rate);
  buffer.copyToChannel(data.map((x, i) => x * gain * Math.min(1, i / fadeIn, (data.length - i) / fadeOut)), 0);
  return buffer;
}

export function createBuzzerPlayer(audio) {
  const ready = new Map(); // id -> promise of its audio
  let playing;
  let turn = 0;
  function prepare(id) {
    if (byId.has(id) && !ready.has(id)) {
      ready.set(id, load(id, audio).catch((error) => {
        console.error(`Could not load the ${id} buzzer:`, error);
        ready.delete(id); // so it is tried again
      }));
    }
    return ready.get(id);
  }
  function stop() {
    turn += 1;
    playing?.stop();
    playing = undefined;
  }
  // Resolves to false if there was nothing to play.
  async function play(id) {
    stop();
    const mine = turn;
    const buffer = await prepare(id);
    if (mine !== turn) return true; // something else has taken over
    if (!buffer) return false;
    playing = audio.createBufferSource();
    playing.buffer = buffer;
    playing.connect(audio.destination);
    playing.start();
    return true;
  }
  return { prepare, play, stop };
}
