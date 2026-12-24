// The six effects extracted from the original game, with the rules of GameAudio.cs.
import applause from '../../simulator/assets/audio/applause.wav?url';
import bounce from '../../simulator/assets/audio/bounce.wav?url';
import clap from '../../simulator/assets/audio/clap.wav?url';
import hit from '../../simulator/assets/audio/hit.wav?url';
import laugh from '../../simulator/assets/audio/laugh.wav?url';
import uh from '../../simulator/assets/audio/uh.wav?url';
import { store } from './store';

const files = { applause, bounce, clap, hit, laugh, uh };
export type Effect = keyof typeof files;

let context: AudioContext | null = null;
let muted = store.get('muted') === '1';
const buffers = new Map<Effect, AudioBuffer>();
const playing = new Map<Effect, AudioBufferSourceNode>();

async function load(target: AudioContext): Promise<void> {
  await Promise.all(Object.entries(files).map(async ([name, url]) => {
    try {
      const response = await fetch(url);
      buffers.set(name as Effect, await target.decodeAudioData(await response.arrayBuffer()));
    } catch (error) { console.warn(`Som "${name}" indisponível`, error); } // the game goes on without it
  }));
}

/** Browsers only allow sound after a touch or key press. */
export function unlockSound(): void {
  if (muted) return;
  if (!context) { context = new AudioContext(); void load(context); }
  if (context.state === 'suspended') void context.resume();
}
export const isMuted = () => muted;
export function toggleMute(): void {
  muted = !muted;
  store.set('muted', muted ? '1' : '0');
  if (muted) stopSounds(); else unlockSound();
}

/** A new shot cuts what was left of the previous one, such as a long applause. */
export function stopSounds(): void {
  for (const source of playing.values()) source.stop();
  playing.clear();
}

export function play(name: Effect): void {
  const buffer = buffers.get(name);
  if (muted || !buffer || context?.state !== 'running') return;
  playing.get(name)?.stop(); // the same effect starts over instead of piling up
  const source = new AudioBufferSourceNode(context, { buffer });
  source.connect(new GainNode(context, { gain: name === 'hit' || name === 'bounce' ? 0.65 : 0.4 })).connect(context.destination);
  source.onended = () => { if (playing.get(name) === source) playing.delete(name); };
  playing.set(name, source);
  source.start();
}

/** Not in the original, where everybody shares one screen: tells it is your turn. */
export function chime(): void {
  if (muted || context?.state !== 'running') return;
  [659, 880].forEach((frequency, i) => {
    const start = context!.currentTime + i * 0.12;
    const oscillator = new OscillatorNode(context!, { frequency });
    const gain = new GainNode(context!, { gain: 0 });
    gain.gain.setValueAtTime(0, start);
    gain.gain.linearRampToValueAtTime(0.14, start + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.25);
    oscillator.connect(gain).connect(context!.destination);
    oscillator.start(start);
    oscillator.stop(start + 0.25);
  });
}
