// Drawing only: course mesh, balls and an orthographic camera seen from 30° above, with the
// colors of the desktop client (CourseScene.cs, BallVisual.cs and SceneCamera.cs).
import {
  BufferGeometry, CircleGeometry, Color, ColorManagement, CylinderGeometry, DoubleSide, Float32BufferAttribute, GreaterDepth, Group,
  LinearSRGBColorSpace, LineBasicMaterial, LineSegments, Mesh, MeshBasicMaterial, OrthographicCamera, Quaternion, Scene,
  ShaderMaterial, SphereGeometry, Vector3, WebGLRenderer,
} from 'three';
import type { Course, Point } from './protocol';

ColorManagement.enabled = false; // plain sRGB values from end to end, as in the original drawing

export const BALL_RADIUS = 4;
const COS = Math.sqrt(3) / 2, SIN = 0.5; // elevation of 30°
export interface BallLook { id: string; color: string; x: number; y: number; z: number; ghost: boolean; clipZ?: number }
export interface Insets { top: number; right: number; bottom: number; left: number }
export interface Screen { x: number; y: number }

const world = (x: number, y: number, z: number) => new Vector3(x, z, -y);
const UP = new Vector3(0, 1, 0);

class Triangles {
  readonly positions: number[] = [];
  readonly colors: number[] = [];
  add(points: Vector3[], r: number, g: number, b: number): void {
    for (let i = 1; i < points.length - 1; i++)
      for (const p of [points[0]!, points[i]!, points[i + 1]!]) {
        this.positions.push(p.x, p.y, p.z);
        this.colors.push(r / 255, g / 255, b / 255);
      }
  }
}

function buildCourse(course: Course): Group {
  const triangles = new Triangles();
  const seams: number[] = [];
  const floor = Math.min(...course.surfaces.flatMap(s => s.points.map(p => p[2]))) - 24;
  const seen = new Set<string>();
  course.surfaces.forEach(({ points, ids, neighbors }, index) => {
    const corners = points.map(p => world(...p));
    const lift = Math.min(20, Math.max(0, Math.trunc(points[0]![2] / 8)));
    triangles.add(corners, 92 + lift, 151 + lift, 113 + lift);
    corners.forEach((a, i) => {
      const next = (i + 1) % corners.length, b = corners[next]!;
      if (neighbors[i] !== 0) {
        if (neighbors[i]! > index + 1) seams.push(a.x, a.y + 0.12, a.z, b.x, b.y + 0.12, b.z);
        return;
      }
      // An internal wall belongs to both sides: draw it once.
      const key = [ids[i]!, ids[next]!].sort((m, n) => m - n).join();
      if (seen.has(key)) return;
      seen.add(key);
      triangles.add([a, b, new Vector3(b.x, floor, b.z), new Vector3(a.x, floor, a.z)], 47, 78, 68);
      const side = new Vector3().subVectors(b, a).normalize().cross(UP).normalize().multiplyScalar(2);
      const corner = (p: Vector3, sign: number, height: number) => p.clone().addScaledVector(side, sign).addScaledVector(UP, height);
      triangles.add([corner(a, -1, 0), corner(b, -1, 0), corner(b, -1, 8), corner(a, -1, 8)], 205, 197, 165);
      triangles.add([corner(b, 1, 0), corner(a, 1, 0), corner(a, 1, 8), corner(b, 1, 8)], 175, 169, 143);
      triangles.add([corner(a, -1, 8), corner(b, -1, 8), corner(b, 1, 8), corner(a, 1, 8)], 244, 232, 194);
      for (const p of [a, b]) triangles.add([corner(p, 1, 0), corner(p, -1, 0), corner(p, -1, 8), corner(p, 1, 8)], 219, 207, 174);
    });
  });

  const group = new Group();
  const mesh = new BufferGeometry();
  mesh.setAttribute('position', new Float32BufferAttribute(triangles.positions, 3));
  mesh.setAttribute('color', new Float32BufferAttribute(triangles.colors, 3));
  group.add(new Mesh(mesh, new MeshBasicMaterial({ vertexColors: true, side: DoubleSide })));
  const lines = new BufferGeometry();
  lines.setAttribute('position', new Float32BufferAttribute(seams, 3));
  group.add(new LineSegments(lines, new LineBasicMaterial({ color: 0x97be94 })));

  const target = world(...course.target);
  const cup = new Mesh(new CircleGeometry(8, 40), new MeshBasicMaterial({ color: 0x0c1e1f }));
  cup.rotation.x = -Math.PI / 2;
  cup.position.copy(target).addScaledVector(UP, 0.35);
  const pole = new Mesh(new CylinderGeometry(0.75, 0.75, 38, 8), new MeshBasicMaterial({ color: 0xeeead0 }));
  pole.position.copy(target).addScaledVector(UP, 19);
  const flag = new BufferGeometry();
  flag.setAttribute('position', new Float32BufferAttribute([0, 38, 0, 20, 31, 0, 0, 24, 0], 3));
  const cloth = new Mesh(flag, new MeshBasicMaterial({ color: 0xf4826a, side: DoubleSide }));
  cloth.name = 'flag';
  cloth.position.copy(target);
  group.add(cup, pole, cloth);
  return group;
}

function dispose(group: Group): void {
  group.traverse(node => {
    if (!(node instanceof Mesh || node instanceof LineSegments)) return;
    node.geometry.dispose();
    (node.material as MeshBasicMaterial).dispose();
  });
}

const SPOTS = Array.from({ length: 28 }, (_, i) => {
  const y = 1 - 2 * (i + 0.5) / 28, r = Math.sqrt(1 - y * y), angle = i * 2.39996323;
  return new Vector3(r * Math.cos(angle), y, r * Math.sin(angle));
});
const ballGeometry = new SphereGeometry(BALL_RADIUS, 40, 28);
const shadowGeometry = new CircleGeometry(5.5, 28);
const fillGeometry = new CircleGeometry(BALL_RADIUS, 28);
const OUTLINE_RADIUS = BALL_RADIUS + 1.1;
const outlineGeometry = new CircleGeometry(OUTLINE_RADIUS, 28);

/**
 * How far in front of the ball something must be to count as hiding it: enough to skip the ground
 * the ball rests on, which cuts deeper into the discs on a slope seen from the side.
 */
function hiddenBy(course: Course, { x, y }: BallLook, back: Vector3): number {
  let depth = 1.5;
  for (const { points } of course.surfaces) {
    const under = points.every(([ax, ay], i) => {
      const [bx, by] = points[(i + 1) % points.length]!;
      return (bx - ax) * (y - ay) - (by - ay) * (x - ax) <= OUTLINE_RADIUS * Math.hypot(bx - ax, by - ay);
    });
    if (!under) continue;
    const [a, b, c] = points as [Point, Point, Point];
    const normal = world(-(b[2] - a[2]) / (b[0] - a[0]), -(c[2] - b[2]) / (c[1] - b[1]), 1).normalize();
    const facing = Math.max(0.1, normal.dot(back));
    depth = Math.max(depth, (OUTLINE_RADIUS * Math.sqrt(1 - Math.min(1, facing * facing)) - BALL_RADIUS * normal.y) / facing + 0.3);
  }
  return Math.min(4, depth); // beyond this the slope really is in front of the ball
}

/** Flat disc that only shows where the course is in front of it: GreaterDepth inverts the usual test. */
function hiddenDisc(geometry: CircleGeometry, color: number, order: number): Mesh<CircleGeometry, MeshBasicMaterial> {
  const disc = new Mesh(geometry, new MeshBasicMaterial({ color, depthFunc: GreaterDepth, depthWrite: false }));
  disc.renderOrder = order; // after the course, before the ball itself
  return disc;
}

class BallMesh {
  readonly group = new Group();
  readonly ball: Mesh<SphereGeometry, ShaderMaterial>;
  readonly shadow: Mesh<CircleGeometry, MeshBasicMaterial>;
  /** Ball with a dark outline seen through whatever covers it. */
  private readonly outline = hiddenDisc(outlineGeometry, 0x0e1922, -2);
  private readonly fill = hiddenDisc(fillGeometry, 0xffffff, -1);
  private readonly last = new Vector3(NaN);

  constructor() {
    this.ball = new Mesh(ballGeometry, new ShaderMaterial({
      uniforms: { tint: { value: new Color() }, opacity: { value: 1 }, clipY: { value: -1e9 }, spots: { value: SPOTS } },
      vertexShader: `varying vec3 local; varying vec3 turned; varying float height;
        void main() {
          local = normal; turned = mat3(modelMatrix) * normal;
          vec4 p = modelMatrix * vec4(position, 1.0); height = p.y;
          gl_Position = projectionMatrix * viewMatrix * p;
        }`,
      fragmentShader: `uniform vec3 tint; uniform float opacity; uniform float clipY; uniform vec3 spots[28];
        varying vec3 local; varying vec3 turned; varying float height;
        void main() {
          if (height < clipY) discard;
          float light = 0.65 + 0.35 * max(0.0, dot(normalize(turned), normalize(vec3(-1.0, 2.0, 1.0))));
          float nearest = -1.0; vec3 n = normalize(local);
          for (int i = 0; i < 28; i++) nearest = max(nearest, dot(n, spots[i]));
          float edge = fwidth(nearest);
          float dimple = smoothstep(0.989 - edge, 0.989 + edge, nearest);
          gl_FragColor = vec4(tint * light * (1.0 - 0.55 * dimple), opacity);
        }`,
    }));
    this.shadow = new Mesh(shadowGeometry, new MeshBasicMaterial({ color: 0x1e4032, transparent: true, depthWrite: false }));
    this.shadow.rotation.x = -Math.PI / 2;
    this.group.add(this.shadow, this.outline, this.fill, this.ball);
  }

  update(look: BallLook): void {
    const center = world(look.x, look.y, look.z + BALL_RADIUS);
    const moved = new Vector3().subVectors(center, this.last);
    // A long jump is a new course or turn, not rolling.
    if (moved.lengthSq() > 1e-6 && moved.length() < 60) {
      const axis = new Vector3().crossVectors(UP, moved);
      if (axis.lengthSq() > 1e-6)
        this.ball.quaternion.premultiply(new Quaternion().setFromAxisAngle(axis.normalize(), moved.length() / BALL_RADIUS)).normalize();
    }
    this.last.copy(center);
    this.ball.position.copy(center);
    this.shadow.position.copy(world(look.x, look.y, look.z + 0.2));
    this.shadow.visible = look.clipZ === undefined;
    this.shadow.material.opacity = look.ghost ? 0.35 : 1;
    const { uniforms } = this.ball.material;
    uniforms.tint!.value.set(look.color);
    uniforms.opacity!.value = look.ghost ? 0.45 : 1;
    uniforms.clipY!.value = look.clipZ ?? -1e9;
    this.ball.material.transparent = look.ghost;
    this.ball.material.depthWrite = !look.ghost;
    this.group.renderOrder = look.ghost ? 2 : 1;
    // Only the ball in play, and not while it sinks into the cup, where the ground hides it on purpose.
    this.outline.visible = this.fill.visible = !look.ghost && look.clipZ === undefined;
    this.fill.material.color.set(look.color);
  }

  /** Turns the discs to the camera. */
  face(rotation: Quaternion, back: Vector3, depth: number): void {
    for (const disc of [this.outline, this.fill]) {
      disc.quaternion.copy(rotation);
      disc.position.copy(this.ball.position).addScaledVector(back, depth);
    }
  }

  dispose(): void { for (const mesh of [this.ball, this.shadow, this.outline, this.fill]) mesh.material.dispose(); }
}

export class CourseView {
  yaw = 0;
  /** Extra zoom chosen with the wheel or two fingers. */
  zoom = 1;
  insets: Insets = { top: 0, right: 0, bottom: 0, left: 0 };
  width = 1;
  height = 1;
  private scale = 0; // pixels per course unit; 0 = jump straight to the next framing
  private readonly focus = new Vector3();
  private readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly camera = new OrthographicCamera();
  private readonly balls = new Map<string, BallMesh>();
  private course: Course | null = null;
  private mesh: Group | null = null;
  private drawn = '';

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'low-power' });
    this.renderer.outputColorSpace = LinearSRGBColorSpace;
    this.renderer.setClearColor(0x0e1922);
    canvas.addEventListener('webglcontextrestored', () => { this.drawn = ''; });
    new ResizeObserver(() => this.resize(canvas)).observe(canvas);
    this.resize(canvas);
  }

  private resize(canvas: HTMLCanvasElement): void {
    this.width = Math.max(1, canvas.clientWidth);
    this.height = Math.max(1, canvas.clientHeight);
    this.renderer.setPixelRatio(Math.min(2, devicePixelRatio));
    this.renderer.setSize(this.width, this.height, false);
    this.drawn = '';
  }

  setCourse(course: Course): void {
    if (this.course === course) return;
    if (this.mesh) { this.scene.remove(this.mesh); dispose(this.mesh); }
    this.course = course;
    this.mesh = buildCourse(course);
    this.scene.add(this.mesh);
    this.zoom = 1;
    this.scale = 0;
    this.drawn = '';
  }

  /** The next framing happens at once instead of gliding there. */
  jump(): void { this.scale = 0; }

  private get right(): Vector3 { return new Vector3(Math.cos(this.yaw), 0, -Math.sin(this.yaw)); }
  private get up(): Vector3 { return new Vector3(-Math.sin(this.yaw) * SIN, COS, -Math.cos(this.yaw) * SIN); }
  /** From the course to the eye. */
  private get back(): Vector3 { return new Vector3(Math.sin(this.yaw) * COS, SIN, Math.cos(this.yaw) * COS); }
  private get center(): Screen {
    const { top, right, bottom, left } = this.insets;
    return { x: (left + this.width - right) / 2, y: (top + this.height - bottom) / 2 };
  }

  /** Glides so that all points fit in the part of the screen free of panels. */
  frame(points: Point[], seconds: number, limits: { max: number }): void {
    const { right, up, back } = this;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const point of points) {
      const p = world(...point);
      const x = p.dot(right), y = p.dot(up);
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    const width = Math.max(80, this.width - this.insets.left - this.insets.right) * 0.86;
    const height = Math.max(80, this.height - this.insets.top - this.insets.bottom) * 0.82;
    const wanted = Math.min(width / Math.max(1, maxX - minX), height / Math.max(1, maxY - minY), limits.max) * this.zoom;
    const jump = this.scale === 0;
    this.scale = jump ? wanted : this.scale * (wanted / this.scale) ** (1 - Math.exp(-(wanted < this.scale ? 8 : 4) * seconds));
    const glide = jump ? 1 : 1 - Math.exp(-6 * seconds);
    // Zoomed in by hand, keep the ball (first point) in the middle rather than the whole set.
    const ball = world(...points[0]!);
    const near = Math.min(1, Math.max(0, (this.zoom - 1) * 1.5));
    const targetX = (minX + maxX) / 2 * (1 - near) + ball.dot(right) * near;
    const targetY = (minY + maxY) / 2 * (1 - near) + ball.dot(up) * near;
    this.focus.addScaledVector(right, (targetX - this.focus.dot(right)) * glide)
      .addScaledVector(up, (targetY - this.focus.dot(up)) * glide);
    // Depth is invisible in this projection; keep it from drifting.
    this.focus.addScaledVector(back, (ball.y - this.focus.y) / back.y);
  }

  project(x: number, y: number, z: number): Screen {
    const p = world(x, y, z).sub(this.focus), { center } = this;
    return { x: center.x + p.dot(this.right) * this.scale, y: center.y - p.dot(this.up) * this.scale };
  }

  /** Direction on the course (unit vector) seen on screen as (dx, dy). */
  groundDirection(dx: number, dy: number): Screen {
    const a = dx, b = -dy / SIN, cos = Math.cos(this.yaw), sin = Math.sin(this.yaw);
    const x = a * cos - b * sin, y = a * sin + b * cos, length = Math.hypot(x, y) || 1;
    return { x: x / length, y: y / length };
  }
  screenDirection(x: number, y: number): Screen {
    const cos = Math.cos(this.yaw), sin = Math.sin(this.yaw);
    const dx = x * cos + y * sin, dy = -SIN * (y * cos - x * sin), length = Math.hypot(dx, dy) || 1;
    return { x: dx / length, y: dy / length };
  }

  render(looks: BallLook[]): void {
    // Nothing moved: spare the battery.
    const state = [this.yaw, this.scale, ...this.focus.toArray(), ...Object.values(this.insets),
      ...looks.flatMap(l => [l.id, l.color, l.x, l.y, l.z, l.ghost, l.clipZ])].join();
    if (state === this.drawn) return;
    this.drawn = state;

    for (const [id, ball] of this.balls)
      if (!looks.some(l => l.id === id)) { this.scene.remove(ball.group); ball.dispose(); this.balls.delete(id); }
    for (const look of looks) {
      let ball = this.balls.get(look.id);
      if (!ball) { ball = new BallMesh(); this.balls.set(look.id, ball); this.scene.add(ball.group); }
      ball.update(look);
    }
    // The flag always shows its face, so it never disappears edge-on.
    const flag = this.mesh?.getObjectByName('flag');
    if (flag) flag.rotation.y = this.yaw;

    const { camera, center } = this;
    Object.assign(camera, {
      left: -center.x / this.scale, right: (this.width - center.x) / this.scale,
      top: center.y / this.scale, bottom: -(this.height - center.y) / this.scale, near: 1, far: 12000,
    });
    camera.updateProjectionMatrix();
    camera.position.copy(this.focus).addScaledVector(this.back, 6000);
    camera.lookAt(this.focus);
    for (const look of looks)
      this.balls.get(look.id)!.face(camera.quaternion, this.back, this.course ? hiddenBy(this.course, look, this.back) : 0);
    this.renderer.render(this.scene, camera);
  }
}
