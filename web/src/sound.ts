// Effects made on the spot with Web Audio. The WAVs of the original game have no known
// redistribution license (see README.md), so the page does not use them.
import { store } from './store';

let context: AudioContext | null = null;
let muted = store.get('muted') === '1';

/** Browsers only allow sound after a touch or key press. */
export function unlockSound(): void {
  if (muted) return;
  context ??= new AudioContext();
  if (context.state === 'suspended') void context.resume();
}
export const isMuted = () => muted;
export function toggleMute(): void {
  muted = !muted;
  store.set('muted', muted ? '1' : '0');
  if (!muted) unlockSound();
}

function tone(from: number, to: number, at: number, length: number, volume: number, type: OscillatorType = 'sine'): void {
  if (!context) return;
  const start = context.currentTime + at;
  const oscillator = new OscillatorNode(context, { type, frequency: from });
  const gain = new GainNode(context, { gain: 0 });
  oscillator.frequency.exponentialRampToValueAtTime(to, start + length);
  gain.gain.setValueAtTime(0, start);
  gain.gain.linearRampToValueAtTime(volume, start + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
  oscillator.connect(gain).connect(context.destination);
  oscillator.start(start);
  oscillator.stop(start + length);
}

const effects = {
  hit: () => { tone(1500, 320, 0, 0.05, 0.4, 'triangle'); tone(260, 120, 0, 0.09, 0.3); },
  bounce: () => { tone(420, 170, 0, 0.08, 0.32, 'triangle'); },
  cup: () => { [620, 480, 560].forEach((f, i) => tone(f, f * 0.7, i * 0.075, 0.07, 0.25, 'triangle')); },
  good: () => { [523, 659, 784, 1047].forEach((f, i) => tone(f, f, 0.32 + i * 0.1, 0.35, 0.16, 'triangle')); },
  miss: () => { tone(392, 277, 0, 0.35, 0.16, 'triangle'); },
  limit: () => { tone(294, 277, 0, 0.25, 0.18, 'triangle'); tone(220, 185, 0.25, 0.5, 0.18, 'triangle'); },
  turn: () => { tone(659, 659, 0, 0.14, 0.14); tone(880, 880, 0.12, 0.25, 0.14); },
};
export function play(name: keyof typeof effects): void {
  if (!muted && context?.state === 'running') effects[name]();
}
