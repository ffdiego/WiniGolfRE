// Plays a trajectory received from the server. Nothing here decides anything.
import type { Point, ShotMessage } from './protocol';
import { play, stopSounds } from './sound';

const STEP_MS = 20;

/** Ball falling into the cup: port of CaptureMotion.cs, in course axes. Returns the ball center. */
function fall(target: Point, from: Point, vx: number, vy: number, seconds: number): Point {
  const mouth = target[2] + 0.36;
  let [x, y] = from, z = from[2] + 4;
  let sx = vx * 50, sy = vy * 50, sz = 0;
  for (let left = Math.min(1, Math.max(0, seconds)); left > 1e-9;) {
    const dt = Math.min(left, 1 / 240);
    sx += (-120 * (x - target[0]) - 12 * sx) * dt;
    sy += (-120 * (y - target[1]) - 12 * sy) * dt;
    sz -= 600 * dt;
    x += sx * dt; y += sy * dt; z += sz * dt;
    const rx = x - target[0], ry = y - target[1], distance = Math.hypot(rx, ry);
    if (distance > 4 && z >= mouth) {
      // The ball rolls over the lip until it fits the opening.
      const support = mouth + (distance >= 8 ? 4 : Math.sqrt(16 - (8 - distance) ** 2));
      if (z < support) { z = support; sz = 0; }
    }
    if (z < mouth && distance > 4) {
      const nx = rx / distance, ny = ry / distance, outward = sx * nx + sy * ny;
      x = target[0] + nx * 4; y = target[1] + ny * 4;
      if (outward > 0) { sx -= nx * 1.25 * outward; sy -= ny * 1.25 * outward; }
    }
    if (z < mouth - 12) { z = mouth - 12; if (sz < 0) sz *= -0.15; }
    left -= dt;
  }
  return [x, y, z];
}

export class Playback {
  readonly shot: ShotMessage;
  private readonly startedAt: number;
  private readonly steps: number;
  private readonly cues: { step: number; run: () => void }[];

  constructor(shot: ShotMessage, par: number) {
    this.shot = shot;
    this.startedAt = performance.now() - shot.elapsedMs;
    this.steps = shot.path.length / 3 - 1;
    this.cues = [{ step: 0, run: () => { stopSounds(); play('hit'); } }, ...shot.bounces.map(step => ({ step, run: () => play('bounce') }))];
    if (shot.nearMiss !== null) this.cues.push({ step: shot.nearMiss, run: () => play('uh') });
    if (shot.outcome === 'captured')
      this.cues.push({ step: this.steps, run: () => play(shot.strokes < par ? 'applause' : 'clap') });
    if (shot.penalty > 0) this.cues.push({ step: this.steps, run: () => play('laugh') });
    this.cues.sort((a, b) => a.step - b.step);
  }

  private get time(): number { return (performance.now() - this.startedAt) / STEP_MS; }
  get finished(): boolean { return this.time >= this.steps; }
  get captured(): boolean { return this.finished && this.shot.outcome === 'captured'; }

  private at(step: number): Point {
    const i = Math.min(this.steps, Math.max(0, step)) * 3, { path } = this.shot;
    return [path[i]!, path[i + 1]!, path[i + 2]!];
  }

  position(ahead = 0): Point {
    const time = Math.min(this.steps, Math.max(0, this.time) + ahead), step = Math.floor(time);
    const a = this.at(step), b = this.at(step + 1), t = time - step;
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  }

  /** Where to draw the ball; null once it is out of sight inside the cup. */
  sample(target: Point): { point: Point; clipZ?: number } | null {
    if (!this.captured) return { point: this.position() };
    const { endVx, endVy } = this.shot;
    const [x, y, center] = fall(target, this.at(this.steps), endVx, endVy, (this.time - this.steps) * STEP_MS / 1000);
    const clipZ = target[2] + 0.36;
    return center + 4 < clipZ ? null : { point: [x, y, center - 4], clipZ };
  }

  /** Runs the sounds that became due. Late ones (tab in the background) are skipped. */
  runCues(): void {
    const { time } = this;
    while (this.cues.length && this.cues[0]!.step <= time) {
      const cue = this.cues.shift()!;
      if ((time - cue.step) * STEP_MS <= 150) cue.run();
    }
  }
}
