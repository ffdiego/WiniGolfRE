// Slingshot: drag anywhere, let go to shoot. The direction is the one seen on the ground and the
// strength is the size of the drag on the screen. Zooming in by hand stretches the scale: at 3x,
// the same strength takes a drag three times longer, which makes short putts easy on a phone.
import type { CourseView, Screen } from './scene';

export const MAX_PULL = 250; // course units at 100%, same as the engine
const DEAD_ZONE = 0.03;

export interface Pull { x: number; y: number }

export class Aim {
  /** Drag on the screen, already limited; null when not aiming. */
  drag: Screen | null = null;
  private origin: Screen | null = null;
  private pointer = -1;
  private readonly touches = new Map<number, Screen>();
  private pinch: { distance: number; zoom: number } | null = null;
  private readonly view: CourseView;
  private readonly allowed: () => boolean;
  private readonly onChange: (pull: Pull | null) => void;
  private readonly onShoot: (pull: Pull) => void;

  constructor(canvas: HTMLCanvasElement, view: CourseView, allowed: () => boolean,
    onChange: (pull: Pull | null) => void, onShoot: (pull: Pull) => void) {
    this.view = view; this.allowed = allowed; this.onChange = onChange; this.onShoot = onShoot;
    canvas.addEventListener('pointerdown', e => {
      canvas.setPointerCapture(e.pointerId);
      this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.touches.size === 2) {
        this.cancel();
        this.pinch = { distance: this.spread(), zoom: view.zoom };
      } else if (this.touches.size === 1 && e.button === 0 && allowed()) {
        this.pointer = e.pointerId;
        this.origin = { x: e.clientX, y: e.clientY };
        this.set({ x: 0, y: 0 });
      }
    });
    canvas.addEventListener('pointermove', e => {
      if (!this.touches.has(e.pointerId)) return;
      this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.pinch && this.touches.size >= 2) this.zoomTo(this.pinch.zoom * this.spread() / this.pinch.distance);
      else if (this.origin && e.pointerId === this.pointer) this.set({ x: e.clientX - this.origin.x, y: e.clientY - this.origin.y });
    });
    const release = (e: PointerEvent) => {
      this.touches.delete(e.pointerId);
      if (this.touches.size < 2) this.pinch = null;
      if (!this.origin || e.pointerId !== this.pointer) return;
      if (e.type === 'pointerup') this.shoot(); else this.cancel();
    };
    canvas.addEventListener('pointerup', release);
    canvas.addEventListener('pointercancel', release);
    canvas.addEventListener('contextmenu', e => { if (this.drag) { e.preventDefault(); this.cancel(); } });
    canvas.addEventListener('wheel', e => {
      e.preventDefault();
      if (!this.drag) this.zoomTo(view.zoom * Math.exp(-e.deltaY * (e.deltaMode ? 0.04 : 0.0015)));
    }, { passive: false });
    canvas.addEventListener('keydown', e => this.key(e));
  }

  private spread(): number {
    const [a, b] = [...this.touches.values()];
    return Math.max(10, Math.hypot(a!.x - b!.x, a!.y - b!.y));
  }
  private zoomTo(zoom: number): void { this.view.zoom = Math.min(4, Math.max(0.35, zoom)); }

  /** Pixels of a 100% drag, which may not fit on the screen when zoomed in. */
  get reach(): number { return Math.min(260, Math.min(this.view.width, this.view.height) * 0.45) * Math.max(1, this.view.zoom); }
  get strength(): number { return this.drag ? Math.hypot(this.drag.x, this.drag.y) / this.reach : 0; }
  get weak(): boolean { return this.strength < DEAD_ZONE; }

  private set(drag: Screen): void {
    const length = Math.hypot(drag.x, drag.y), factor = length > this.reach ? this.reach / length : 1;
    this.drag = { x: drag.x * factor, y: drag.y * factor };
    this.onChange(this.pull());
  }

  private pull(): Pull | null {
    if (!this.drag || this.weak) return null;
    const direction = this.view.groundDirection(this.drag.x, this.drag.y), length = this.strength * MAX_PULL;
    return { x: direction.x * length, y: direction.y * length };
  }

  /** The line somebody else is pulling, on this screen. */
  dragFor(pull: Pull): Screen {
    const direction = this.view.screenDirection(pull.x, pull.y), length = Math.min(1, Math.hypot(pull.x, pull.y) / MAX_PULL) * this.reach;
    return { x: direction.x * length, y: direction.y * length };
  }

  cancel(): void {
    this.origin = null;
    if (!this.drag) return;
    this.drag = null;
    this.onChange(null);
  }

  private shoot(): void {
    const pull = this.pull();
    if (pull && this.allowed()) { this.origin = null; this.drag = null; this.onShoot(pull); } else this.cancel();
  }

  /** Arrows turn and set the strength, Enter shoots, Esc gives up. */
  private key(e: KeyboardEvent): void {
    const turn = { ArrowLeft: -1, ArrowRight: 1 }[e.key] ?? 0, push = { ArrowUp: 1, ArrowDown: -1 }[e.key] ?? 0;
    if (e.key === 'Escape') { this.cancel(); return; }
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (this.drag) this.shoot(); return; }
    if ((!turn && !push) || !this.allowed()) return;
    e.preventDefault();
    const step = e.shiftKey ? 5 : 1;
    const angle = (this.drag ? Math.atan2(this.drag.y, this.drag.x) : Math.PI / 2) + turn * step * Math.PI / 180;
    const strength = Math.min(1, Math.max(0.05, (this.drag ? this.strength : 0.3) + push * step / 100));
    this.set({ x: Math.cos(angle) * strength * this.reach, y: Math.sin(angle) * strength * this.reach });
  }
}
