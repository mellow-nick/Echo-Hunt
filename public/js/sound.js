// All sounds are made in code with the Web Audio API, so there are no audio files.
let ctx, out, level = 0.6, beatAt = 0;   // level: 0 is silent, 1 is loudest

export function unlockSound() {
  if (ctx) { ctx.resume(); return; }
  const Audio = window.AudioContext || window.webkitAudioContext;
  if (!Audio) return;
  ctx = new Audio();
  out = ctx.createGain();
  out.gain.value = level * 0.8;
  out.connect(ctx.destination);
}

export function setVolume(value) {
  level = Math.max(0, Math.min(1, value));
  if (out) out.gain.value = level * 0.8;
}

function tone({ from, to = from, time, volume, type = 'sine', delay = 0, pan = 0 }) {
  if (!ctx || !level) return;
  const t = ctx.currentTime + delay;
  const osc = ctx.createOscillator(), gain = ctx.createGain(), side = ctx.createStereoPanner();
  osc.type = type;
  osc.frequency.setValueAtTime(from, t);
  osc.frequency.exponentialRampToValueAtTime(to, t + time);
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(Math.max(volume, 0.0002), t + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + time);
  side.pan.value = Math.max(-1, Math.min(1, pan));
  osc.connect(gain).connect(side).connect(out);
  osc.start(t);
  osc.stop(t + time + 0.05);
}

// Echoes get quieter with distance and come from the correct side.
export function echoSound(hunter, small, distance, side) {
  const volume = (small ? 0.12 : 0.4) / (1 + distance / 12);
  const pitch = hunter ? 330 : 760;
  tone({ from: pitch, to: pitch * 0.94, time: small ? 0.25 : 1.1, volume, pan: side });
  if (!small) tone({ from: pitch, to: pitch * 0.92, time: 0.9, volume: volume * 0.35, delay: 0.32, pan: side });
}
export const crystalSound = () => [880, 1320, 1760].forEach((f, i) => tone({ from: f, time: 0.35, volume: 0.16, delay: i * 0.06, type: 'triangle' }));
export const tagSound = () => { tone({ from: 260, to: 50, time: 0.6, volume: 0.5, type: 'sawtooth' }); };
export const dashSound = () => { tone({ from: 140, to: 620, time: 0.28, volume: 0.3, type: 'sawtooth' }); tone({ from: 900, to: 200, time: 0.4, volume: 0.12, delay: 0.05 }); };
export const countSound = (go) => tone({ from: go ? 660 : 330, time: go ? 0.6 : 0.18, volume: 0.25, type: 'triangle' });

// Heartbeat: faster and louder as the Hunter gets closer.
export function heartbeat(danger, now) {
  if (danger <= 0.02 || now < beatAt) return;
  beatAt = now + 1.05 - danger * 0.7;
  tone({ from: 70, to: 42, time: 0.16, volume: 0.25 + danger * 0.5 });
  tone({ from: 60, to: 38, time: 0.16, volume: 0.15 + danger * 0.4, delay: 0.17 });
}
