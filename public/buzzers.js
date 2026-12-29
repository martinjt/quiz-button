// Every buzzer noise, made from scratch so there are no audio files to load.
// The server imports this too, for the list of ids; only browsers make sound.

// A pitch is one number, or a list of them to glide through over the note.
function glide(param, value, at, length) {
  const points = [value].flat();
  param.setValueAtTime(points[0], at);
  points.slice(1).forEach((p, i) => param.exponentialRampToValueAtTime(p, at + (length * (i + 1)) / (points.length - 1)));
}

function synth(ctx) {
  const hiss = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
  const samples = hiss.getChannelData(0);
  for (let i = 0; i < samples.length; i++) samples[i] = Math.random() * 2 - 1;

  // v: volume, a: attack, hold: keep the level up rather than dying away,
  // lp/hp/bp: filter frequency (may glide), q: filter sharpness.
  function shape(source, at, length, { v = 0.3, a = 0.005, hold, lp, hp, bp, q = 1 }) {
    let out = source;
    for (const [type, freq] of [['lowpass', lp], ['highpass', hp], ['bandpass', bp]]) {
      if (!freq) continue;
      const filter = ctx.createBiquadFilter();
      filter.type = type;
      filter.Q.value = q;
      glide(filter.frequency, freq, at, length);
      out = out.connect(filter);
    }
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.linearRampToValueAtTime(v, at + a);
    if (hold) gain.gain.setValueAtTime(v, Math.max(at + a, at + length - 0.04));
    gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
    out.connect(gain).connect(ctx.destination);
    source.start(at);
    source.stop(at + length);
  }

  // vib: [wobbles per second, how far in Hz]
  function tone(freq, at, length, { type = 'sine', vib, ...rest } = {}) {
    const osc = ctx.createOscillator();
    osc.type = type;
    glide(osc.frequency, freq, at, length);
    if (vib) {
      const wobble = ctx.createOscillator();
      const depth = ctx.createGain();
      wobble.frequency.value = vib[0];
      depth.gain.value = vib[1];
      wobble.connect(depth).connect(osc.frequency);
      wobble.start(at);
      wobble.stop(at + length);
    }
    shape(osc, at, length, rest);
  }

  function noise(at, length, options = {}) {
    const source = ctx.createBufferSource();
    source.buffer = hiss;
    source.loop = true;
    shape(source, at, length, options);
  }

  const chord = (freqs, at, length, options) => freqs.forEach((f) => tone(f, at, length, options));
  const tune = (notes, step, length, options) => notes.forEach((f, i) => f && tone(f, i * step, length, options));
  // Inharmonic overtones are what make metal sound like metal.
  const metal = (f, at, length, v = 0.3) =>
    [[1, 1], [2.76, 0.6], [5.4, 0.35], [8.93, 0.2]].forEach(([ratio, level]) => tone(f * ratio, at, length / ratio ** 0.4, { v: v * level }));
  const repeat = (count, step, play) => { for (let i = 0; i < count; i++) play(i * step, i); };
  return { tone, noise, chord, tune, metal, repeat };
}

const saw = { type: 'sawtooth', hold: true };
const square = { type: 'square', hold: true };
const soft = { type: 'triangle' };

// [id, name, length in seconds, how to play it]. Ids are saved with each quiz.
const GROUPS = {
  'Game show': [
    ['classic', 'Classic buzzer', 0.8, (s) => s.chord([110, 113, 220], 0, 0.8, saw)],
    ['wrong', 'Wrong answer', 1, (s) => { s.chord([140, 146], 0, 0.3, square); s.chord([98, 103], 0.35, 0.65, square); }],
    ['ding', 'Ding', 1.4, (s) => s.metal(1320, 0, 1.4)],
    ['ding-dong', 'Ding dong', 1.6, (s) => { s.metal(660, 0, 0.9); s.metal(523, 0.5, 1.1); }],
    ['triple-beep', 'Triple beep', 0.6, (s) => s.repeat(3, 0.2, (t) => s.tone(1000, t, 0.12, square))],
    ['time-up', 'Time’s up', 1.2, (s) => s.repeat(12, 0.1, (t) => s.chord([520, 780], t, 0.07, square))],
    ['tada', 'Ta-da!', 1.3, (s) => { s.chord([392, 494, 587], 0, 0.16, saw); s.chord([523, 659, 784, 1047], 0.2, 1.1, { type: 'sawtooth' }); }],
    ['jackpot', 'Jackpot', 1.5, (s) => s.repeat(15, 0.1, (t, i) => s.metal(i % 2 ? 1568 : 1175, t, 0.25))],
  ],
  'Horns and alarms': [
    ['air-horn', 'Air horn', 1.2, (s) => [[0, 0.14], [0.19, 0.14], [0.38, 0.8]].forEach(([t, l]) => s.chord([466, 554, 698], t, l, saw))],
    ['car-horn', 'Car horn', 0.8, (s) => { s.chord([349, 440], 0, 0.2, square); s.chord([349, 440], 0.28, 0.5, square); }],
    ['clown-horn', 'Clown horn', 0.7, (s) => { s.tone([260, 330, 300], 0, 0.25, { ...saw, bp: 900, q: 2 }); s.tone([240, 200, 150], 0.3, 0.4, { ...saw, bp: 700, q: 2 }); }],
    ['ship-horn', 'Ship’s horn', 1.8, (s) => s.chord([87, 110, 131], 0, 1.8, { ...saw, a: 0.12, lp: 500 })],
    ['train', 'Steam train', 1.5, (s) => { s.chord([523, 622, 784], 0, 0.4, { ...saw, a: 0.05, lp: 2200 }); s.chord([523, 622, 784], 0.5, 1, { ...saw, a: 0.05, lp: 2200 }); s.noise(0, 1.5, { v: 0.08, hp: 2500, hold: true }); }],
    ['bike-bell', 'Bicycle bell', 1.1, (s) => s.repeat(8, 0.06, (t) => s.metal(2100, t, 0.6, 0.15))],
    ['siren', 'Police siren', 1.6, (s) => s.tone([600, 1300, 600, 1300, 600], 0, 1.6, { ...square, lp: 2500 })],
    ['nee-naw', 'Nee-naw', 1.6, (s) => s.repeat(4, 0.4, (t, i) => s.tone(i % 2 ? 450 : 600, t, 0.39, { ...saw, lp: 2500 }))],
    ['red-alert', 'Red alert', 1.5, (s) => s.repeat(3, 0.5, (t) => s.tone([400, 850], t, 0.42, saw))],
    ['alarm-clock', 'Alarm clock', 1.3, (s) => s.repeat(2, 0.65, (t) => s.repeat(4, 0.12, (u) => s.tone(2050, t + u, 0.07, square)))],
    ['vuvuzela', 'Vuvuzela', 1.4, (s) => s.chord([233, 235, 466], 0, 1.4, { ...saw, a: 0.08, vib: [7, 4], bp: 700, q: 0.8 })],
  ],
  Animals: [
    ['duck', 'Duck', 0.8, (s) => s.repeat(3, 0.25, (t) => s.tone([330, 260, 200], t, 0.18, { ...saw, bp: 1100, q: 4 }))],
    ['cow', 'Cow', 1.6, (s) => s.tone([110, 165, 155, 95], 0, 1.6, { ...saw, a: 0.15, bp: [300, 800, 600, 300], q: 2 })],
    ['cat', 'Cat', 1, (s) => s.tone([500, 850, 750, 420], 0, 1, { ...saw, a: 0.08, vib: [9, 12], bp: [900, 2200, 1500, 800], q: 3 })],
    ['dog', 'Dog', 0.7, (s) => s.repeat(2, 0.35, (t) => { s.tone([300, 480, 180], t, 0.18, { type: 'sawtooth', bp: 900, q: 1.5, v: 0.5 }); s.noise(t, 0.12, { bp: 1100, v: 0.25 }); })],
    ['sheep', 'Sheep', 1.1, (s) => s.tone([390, 420, 360], 0, 1.1, { ...saw, a: 0.05, vib: [11, 45], bp: 1300, q: 2.5 })],
    ['rooster', 'Cockerel', 1.6, (s) => [[[500, 700], 0, 0.18], [[700, 900], 0.22, 0.15], [[800, 1150], 0.41, 0.25], [[1200, 1150, 600], 0.7, 0.85]].forEach(([f, t, l]) => s.tone(f, t, l, { ...saw, bp: 1800, q: 1.5, vib: [22, 25] }))],
    ['frog', 'Frog', 0.9, (s) => s.repeat(2, 0.45, (t) => s.repeat(9, 0.032, (u, i) => s.tone(150 + i * 14, t + u, 0.03, { type: 'sawtooth', bp: 700, q: 3 })))],
    ['owl', 'Owl', 1.5, (s) => [[0, 0.3], [0.45, 0.15], [0.68, 0.8]].forEach(([t, l]) => s.tone([370, 410, 350], t, l, { hold: true, a: 0.05, vib: [6, 5] }))],
    ['songbird', 'Songbird', 1, (s) => s.repeat(5, 0.19, (t, i) => s.tone(i % 2 ? [3800, 2600] : [2500, 4100, 3000], t, 0.12, { hold: true }))],
    ['elephant', 'Elephant', 1.4, (s) => { s.tone([350, 750, 900, 650], 0, 1.4, { ...saw, a: 0.06, vib: [28, 60], bp: 1500, q: 1 }); s.noise(0, 1.3, { bp: 1800, v: 0.08, hold: true }); }],
    ['lion', 'Lion', 1.6, (s) => { s.tone([80, 130, 60], 0, 1.6, { ...saw, a: 0.2, vib: [26, 22], lp: [400, 1100, 300] }); s.noise(0, 1.6, { a: 0.25, bp: [300, 700, 250], v: 0.5 }); }],
    ['monkey', 'Monkey', 1.2, (s) => s.repeat(6, 0.19, (t, i) => s.tone(i % 2 ? [900, 1500] : [420, 620], t, 0.16, { ...soft, hold: true, bp: 1200 }))],
    ['bee', 'Angry bee', 1.2, (s) => s.tone([210, 260, 190, 280, 220], 0, 1.2, { ...saw, vib: [30, 14], bp: 900 })],
  ],
  Cartoon: [
    ['boing', 'Boing', 1, (s) => s.tone([180, 420, 300], 0, 1, { type: 'triangle', vib: [16, 70], v: 0.5 })],
    ['slide-up', 'Slide whistle up', 0.8, (s) => s.tone([400, 2000], 0, 0.8, { hold: true, vib: [7, 12] })],
    ['slide-down', 'Slide whistle down', 0.9, (s) => s.tone([2000, 300], 0, 0.9, { hold: true, vib: [7, 12] })],
    ['pop', 'Pop', 0.3, (s) => { s.tone([300, 1500], 0, 0.09, { v: 0.6 }); s.noise(0.05, 0.04, { hp: 1500 }); }],
    ['raspberry', 'Raspberry', 1, (s) => s.repeat(26, 0.036, (t, i) => { s.tone(95 - i, t, 0.034, { type: 'sawtooth', lp: 900, v: 0.5 }); s.noise(t, 0.025, { bp: 600, v: 0.3 }); })],
    ['whoopee', 'Whoopee cushion', 1.1, (s) => s.tone([130, 95, 120, 70, 50], 0, 1.1, { ...saw, vib: [33, 45], bp: [500, 350, 250], q: 1.5 })],
    ['squeaky-toy', 'Squeaky toy', 0.7, (s) => { s.tone([900, 1700], 0, 0.2, { ...soft, hold: true, vib: [40, 60] }); s.tone([1600, 800], 0.28, 0.35, { ...soft, hold: true, vib: [40, 60] }); }],
    ['sad-trombone', 'Sad trombone', 2, (s) => [[233, 0, 0.35], [220, 0.4, 0.35], [208, 0.8, 0.35], [[196, 190, 175], 1.2, 0.8]].forEach(([f, t, l]) => s.tone(f, t, l, { ...saw, a: 0.04, lp: 1100, vib: t > 1 ? [6, 9] : undefined }))],
    ['bubbles', 'Bubbles', 1.1, (s) => [500, 750, 420, 900, 620, 1100, 700, 1300].forEach((f, i) => s.tone([f, f * 1.9], i * 0.13, 0.1, { v: 0.4 }))],
    ['wind-up', 'Spinning up', 1.2, (s) => s.repeat(16, 0.07, (t, i) => s.tone([200 + i * 55, 420 + i * 80], t, 0.065, soft))],
    ['splat', 'Splat', 0.6, (s) => { s.noise(0, 0.5, { lp: [4000, 250], v: 0.7 }); s.tone([260, 55], 0, 0.3, { v: 0.5 }); }],
  ],
  'Video games': [
    ['coin', 'Coin', 0.8, (s) => { s.tone(988, 0, 0.09, square); s.tone(1319, 0.09, 0.7, { type: 'square' }); }],
    ['power-up', 'Power up', 0.9, (s) => s.tune([392, 494, 587, 784, 988, 1175, 1568, 1976], 0.09, 0.14, { type: 'square' })],
    ['game-over', 'Game over', 1.5, (s) => s.tune([523, 392, 330, 262, 196], 0.25, 0.4, { type: 'square' })],
    ['jump', 'Jump', 0.4, (s) => s.tone([180, 700], 0, 0.35, square)],
    ['laser', 'Laser', 0.7, (s) => s.repeat(3, 0.2, (t) => s.tone([2600, 160], t, 0.19, { type: 'sawtooth' }))],
    ['explosion', 'Explosion', 1.6, (s) => { s.noise(0, 1.6, { lp: [3500, 90], v: 0.9 }); s.tone([130, 32], 0, 0.9, { v: 0.7 }); }],
    ['teleport', 'Teleport', 1.1, (s) => s.repeat(22, 0.048, (t, i) => s.tone(300 + ((i * 7) % 11) * 210, t, 0.05, { type: 'square', v: 0.2 }))],
    ['level-up', 'Level up', 1.2, (s) => { s.tune([523, 523, 523, 698], 0.13, 0.12, square); s.chord([698, 880, 1047], 0.52, 0.65, { type: 'square', v: 0.2 }); }],
  ],
  Musical: [
    ['fanfare', 'Trumpet fanfare', 1.5, (s) => { s.tune([392, 392, 392], 0.13, 0.11, { ...saw, lp: 2500 }); s.chord([523, 659], 0.4, 1.1, { ...saw, a: 0.03, lp: 2500, vib: [5, 4] }); }],
    ['orchestra-hit', 'Orchestra hit', 0.9, (s) => { s.chord([131, 262, 311, 392, 523, 622], 0, 0.9, { type: 'sawtooth', v: 0.2 }); s.noise(0, 0.15, { lp: 2000 }); }],
    ['rock-chord', 'Power chord', 1.5, (s) => s.chord([82, 83, 123, 165, 247], 0, 1.5, { type: 'square', a: 0.003, lp: [3500, 900] })],
    ['harp', 'Harp', 1.6, (s) => s.tune([262, 330, 392, 494, 523, 659, 784, 988, 1047, 1319], 0.07, 0.9, { ...soft, v: 0.25 })],
    ['church-bell', 'Church bell', 2, (s) => { s.metal(220, 0, 2); s.tone(262, 0, 1.6, { v: 0.15 }); }],
    ['steel-drum', 'Steel drum', 1.2, (s) => [523, 659, 784, 659, 1047].forEach((f, i) => { s.tone(f, i * 0.15, 0.5); s.tone(f * 2.01, i * 0.15, 0.3, { v: 0.2 }); })],
    ['organ', 'Spooky organ', 1.8, (s) => { s.tune([880, 784, 880], 0.14, 0.13, square); s.chord([147, 294, 349, 440, 587], 0.45, 1.35, { ...square, v: 0.12 }); }],
    ['disco', 'Disco stab', 1, (s) => [0, 0.22, 0.33, 0.6].forEach((t, i) => s.chord(i === 3 ? [440, 523, 659] : [392, 466, 587], t, i === 3 ? 0.4 : 0.1, { type: 'sawtooth', lp: 3000 }))],
    ['bagpipes', 'Bagpipes', 1.7, (s) => { s.chord([117, 233], 0, 1.7, { ...saw, v: 0.15 }); s.tune([466, 523, 587, 466, 698], 0.32, 0.31, { ...square, bp: 1500, v: 0.4 }); }],
  ],
  'Drums and bangs': [
    ['rimshot', 'Ba-dum tss', 1.4, (s) => { s.tone([210, 120], 0, 0.15, { v: 0.7 }); s.tone([150, 80], 0.17, 0.2, { v: 0.7 }); s.noise(0, 0.05); s.noise(0.17, 0.05); s.noise(0.5, 0.9, { hp: 5000, v: 0.4 }); }],
    ['drumroll', 'Drum roll', 1.5, (s) => { s.repeat(26, 0.045, (t, i) => s.noise(t, 0.06, { bp: 1500, v: 0.12 + i * 0.012 })); s.noise(1.17, 0.33, { hp: 1000, v: 0.7 }); s.tone([180, 60], 1.17, 0.3, { v: 0.7 }); }],
    ['gong', 'Gong', 2, (s) => { s.chord([98, 147, 211, 277, 349, 463], 0, 2, { v: 0.2, a: 0.03 }); s.noise(0, 1.4, { bp: 900, v: 0.12, a: 0.08 }); }],
    ['bongos', 'Bongos', 1, (s) => [380, 380, 260, 380, 260, 190].forEach((f, i) => s.tone([f, f * 0.75], i * 0.14, 0.16, { v: 0.6 }))],
    ['cowbell', 'More cowbell', 0.9, (s) => s.repeat(3, 0.22, (t) => s.chord([562, 845], t, 0.28, { type: 'square', bp: 1000 }))],
    ['whip', 'Whip crack', 0.6, (s) => { s.noise(0, 0.25, { a: 0.2, bp: [500, 4500], v: 0.2 }); s.noise(0.25, 0.2, { hp: 1800, v: 0.9, a: 0.001 }); }],
    ['anvil', 'Anvil', 1.2, (s) => s.repeat(2, 0.3, (t) => { s.metal(1870, t, 0.85); s.noise(t, 0.02, { hp: 3000 }); })],
    ['glass', 'Breaking glass', 1.2, (s) => { s.noise(0, 0.25, { hp: 3500, v: 0.6 }); [3100, 4300, 2500, 5200, 3700, 4700, 2900, 5600].forEach((f, i) => s.tone(f, 0.04 + i * 0.08, 0.3, { v: 0.2 })); }],
  ],
  'Around the house': [
    ['phone', 'Old telephone', 1.5, (s) => s.repeat(2, 0.75, (t) => s.repeat(11, 0.045, (u, i) => s.metal(i % 2 ? 1150 : 1400, t + u, 0.12, 0.2)))],
    ['doorbell', 'Door buzzer', 1, (s) => { s.tone(60, 0, 1, { ...square, lp: 2500, v: 0.4 }); s.tone(120, 0, 1, { ...saw, hp: 400 }); }],
    ['cuckoo', 'Cuckoo clock', 1.5, (s) => s.repeat(2, 0.75, (t) => { s.tone(784, t, 0.22, { ...soft, hold: true, a: 0.02 }); s.tone(622, t + 0.27, 0.35, { ...soft, hold: true, a: 0.02 }); })],
    ['cash-register', 'Cash register', 1.3, (s) => { s.noise(0, 0.05, { bp: 2500, v: 0.5 }); s.noise(0.12, 0.08, { bp: 1200, v: 0.5 }); s.metal(2350, 0.22, 1.05); }],
    ['microwave', 'Microwave', 1.5, (s) => s.repeat(3, 0.5, (t) => s.tone(2000, t, 0.35, { hold: true }))],
    ['typewriter', 'Typewriter', 1.3, (s) => { [0, 0.11, 0.2, 0.33, 0.42, 0.55].forEach((t) => s.noise(t, 0.035, { bp: 2800, v: 0.7 })); s.metal(2600, 0.68, 0.6); }],
    ['kettle', 'Boiling kettle', 1.5, (s) => { s.tone([1500, 2300, 2500], 0, 1.5, { hold: true, a: 0.2, vib: [14, 30] }); s.noise(0, 1.5, { hp: 3000, v: 0.1, hold: true, a: 0.2 }); }],
    ['flush', 'Toilet flush', 2, (s) => { s.noise(0, 2, { a: 0.12, bp: [500, 1500, 700, 250], q: 0.8, v: 0.7 }); s.repeat(6, 0.14, (t, i) => s.tone([170 + i * 20, 330], 1.05 + t, 0.1)); }],
  ],
  'Out of this world': [
    ['ufo', 'Flying saucer', 1.6, (s) => s.tone([500, 900, 500], 0, 1.6, { hold: true, vib: [9, 160] })],
    ['theremin', 'Ghost', 1.7, (s) => s.tone([440, 880, 700, 330], 0, 1.7, { hold: true, a: 0.15, vib: [6, 25] })],
    ['robot', 'Robot', 1.1, (s) => [300, 900, 450, 1300, 600, 220, 1000].forEach((f, i) => s.tone(f, i * 0.15, 0.13, { ...square, vib: [55, 90] }))],
    ['computer', 'Thinking computer', 1.3, (s) => [1200, 1700, 900, 2100, 1400, 1900, 1100, 2300, 1000, 1600, 800, 2000].forEach((f, i) => s.tone(f, i * 0.105, 0.08, { hold: true }))],
    ['warp', 'Warp speed', 1.5, (s) => { s.chord([[60, 1400], [61, 1900]], 0, 1.2, { ...saw, a: 0.3, lp: [300, 5000] }); s.noise(1.1, 0.4, { lp: [5000, 200], v: 0.6 }); }],
    ['magic', 'Magic wand', 1.5, (s) => s.repeat(14, 0.06, (t, i) => s.tone(1100 * 1.09 ** i, t, 0.6, { v: 0.15 }))],
  ],
};

export const BUZZERS = Object.entries(GROUPS).flatMap(([group, list]) =>
  list.map(([id, name, length, play]) => ({ id, name, group, length, play })));
const byId = new Map(BUZZERS.map((b) => [b.id, b]));
export const buzzerById = (id) => byId.get(id);

// ---- playing (browsers only) ----

// Rendered ahead and evened out, so no buzzer drowns out another and the TV
// has nothing left to work out when someone buzzes.
async function render({ length, play }, sampleRate) {
  const ctx = new OfflineAudioContext(1, Math.ceil(length * sampleRate), sampleRate);
  play(synth(ctx));
  const buffer = await ctx.startRendering();
  const data = buffer.getChannelData(0);
  let peak = 0;
  let power = 0;
  for (const x of data) { peak = Math.max(peak, Math.abs(x)); power += x * x; }
  const gain = Math.min(0.9 / peak, 0.2 / Math.sqrt(power / data.length));
  for (let i = 0; i < data.length; i++) data[i] *= gain;
  return buffer;
}

export function createBuzzerPlayer(audio) {
  const ready = new Map(); // id -> promise of its audio
  let playing;
  let turn = 0;
  function prepare(id) {
    if (byId.has(id) && !ready.has(id)) ready.set(id, render(byId.get(id), audio.sampleRate));
    return ready.get(id);
  }
  function stop() {
    turn += 1;
    playing?.stop();
    playing = undefined;
  }
  async function play(id) {
    stop();
    const mine = turn;
    const buffer = await prepare(id);
    if (!buffer || mine !== turn) return;
    playing = audio.createBufferSource();
    playing.buffer = buffer;
    playing.connect(audio.destination);
    playing.start();
  }
  return { prepare, play, stop };
}
