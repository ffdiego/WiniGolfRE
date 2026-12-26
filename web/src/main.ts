import '@fontsource-variable/figtree';
import './style.css';
import { Aim, MAX_PULL, type Pull } from './aim';
import { $, h } from './dom';
import { Net } from './net';
import { Playback } from './playback';
import { COLORS, type Course, type PlayerView, type Point, type Profile, type RoomSummary, type RoomView, type ServerMessage } from './protocol';
import { BALL_RADIUS, CourseView, type BallLook, type Screen } from './scene';
import { blockedScreen, GameScreen, HomeScreen, resultScreen, toast, waitingScreen, type Actions } from './screens';
import { chime, unlockSound } from './sound';
import { store } from './store';

const AIM_SEND_MS = 50;
const canvas = $<HTMLCanvasElement>('#course');
const coarse = matchMedia('(pointer: coarse)');
const calm = matchMedia('(prefers-reduced-motion: reduce)');

const response = await fetch('/courses.json').catch(() => null);
if (!response?.ok) {
  blockedScreen('Não deu para carregar o jogo', 'O servidor não respondeu. Confira a conexão e tente de novo.', 'Tentar de novo');
  throw new Error('courses.json indisponível');
}
const courses = await response.json() as Course[];

const savedColor = store.get('color');
let profile: Profile = {
  name: store.get('name') ?? '',
  color: COLORS.some(([hex]) => hex === savedColor) ? savedColor! : COLORS[Math.floor(Math.random() * COLORS.length)]![0],
};
let me = '';
let room: RoomView | null = null;
let rooms: RoomSummary[] | null = null;
let home: HomeScreen | null = null;
let game: GameScreen | null = null;
let playback: Playback | null = null;
let remotePull: Pull | null = null;
/** Camera swing between turns. */
let swing: { from: number; to: number; start: number; duration: number } | null = null;
let shownTurn = -1;
/** Turn whose shot was sent and not answered yet. */
let sentTurn = -1;
let clockEnd: number | null = null;
let lastAimSent = 0;
let clockWarned = false;

const readInvite = () => /^#([a-z]{5})$/i.exec(location.hash)?.[1]?.toUpperCase() ?? null;
let invite = readInvite();
const setHash = (code: string | null) => history.replaceState(null, '', code ? `#${code}` : location.pathname + location.search);

const view = new CourseView(canvas);
const activePlayer = () => room?.players.find(p => p.id === room!.match?.activeId) ?? null;
const canAim = () => room?.status === 'playing' && room.match!.activeId === me && room.match!.phase === 'aim' &&
  sentTurn !== room.match!.turn;

/** Latest aim still to be told to the others; undefined when they are up to date. */
let unsentPull: Pull | null | undefined;
let othersSeeAim = false;
function sendAim(now: number): void {
  if (unsentPull === undefined || !room?.match || (unsentPull && now - lastAimSent < AIM_SEND_MS)) return;
  if (unsentPull || othersSeeAim) net.send({ type: 'aim', turn: room.match.turn, x: unsentPull?.x ?? 0, y: unsentPull?.y ?? 0 });
  othersSeeAim = unsentPull !== null;
  unsentPull = undefined;
  lastAimSent = now;
}

const aim = new Aim(canvas, view, canAim, pull => { unsentPull = pull; },
pull => {
  unsentPull = undefined;
  othersSeeAim = false;
  sentTurn = room!.match!.turn;
  net.send({ type: 'shot', turn: sentTurn, ...pull });
});

const actions: Actions = {
  profile(next) {
    profile = next;
    store.set('name', next.name);
    store.set('color', next.color);
    net.send({ type: 'profile', ...next });
  },
  create: settings => net.send({ type: 'create', settings }),
  join: code => net.send({ type: 'join', code }),
  leave: () => net.send({ type: 'leave' }),
  settings: settings => net.send({ type: 'settings', settings }),
  start: () => net.send({ type: 'start' }),
  again: () => net.send({ type: 'again' }),
};

function showHome(): void {
  room = null; game = null; playback = null; remotePull = null; swing = null; shownTurn = -1;
  aim.cancel();
  setHash(invite);
  home = new HomeScreen(() => profile, invite, actions);
  home.setRooms(rooms);
}

function showRoom(next: RoomView): void {
  const before = room?.match, entering = room?.status !== next.status || room.code !== next.code;
  room = next;
  invite = null;
  home = null;
  setHash(next.code);
  const { match } = next;
  if (next.status !== 'playing' || !match) {
    game = null; playback = null; swing = null; shownTurn = -1;
    aim.cancel();
    if (next.status === 'waiting') waitingScreen(next, me, profile, actions);
    else resultScreen(next, me, courses, actions);
    return;
  }

  if (!game || entering) game = new GameScreen(actions);
  const course = courses[match.courses[match.hole]! - 1]!;
  view.setCourse(course);
  game.update(next, me, course);
  clockEnd = match.remainingMs === null ? null : performance.now() + match.remainingMs;
  if (match.phase === 'aim') sentTurn = -1; // the server is (still) waiting for a shot
  if (match.turn !== shownTurn) {
    shownTurn = match.turn;
    playback = playback?.shot.turn === match.turn ? playback : null;
    remotePull = null;
    clockWarned = false;
    aim.cancel();
    if (match.activeId === me && match.phase === 'aim') {
      if (next.players.length > 1) chime();
      if (!document.activeElement || document.activeElement === document.body) canvas.focus({ preventScroll: true });
    }
    // Coming in the middle of a match, start from the final position.
    const seconds = calm.matches || !before ? 0 : Math.min(0.9, Math.abs(match.yawDelta) * 180 / Math.PI / 2 * 0.02);
    const yaw = turnYaw(course, next.players.find(p => p.id === match.activeId)!, match.yaw);
    swing = seconds > 0 ? { from: view.yaw, to: yaw, start: performance.now(), duration: seconds * 1000 } : null;
    if (!swing) view.yaw = yaw;
  }
}

function receive(message: ServerMessage): void {
  switch (message.type) {
    case 'welcome': me = message.playerId; break;
    case 'rooms':
      rooms = message.rooms;
      if (room) showHome(); // the seat was lost while disconnected
      if (invite && profile.name && !tried.has(invite)) { tried.add(invite); actions.join(invite); }
      home?.setRooms(rooms);
      break;
    case 'room': showRoom(message.room); break;
    case 'left': invite = null; showHome(); break;
    case 'aim': remotePull = room?.match?.turn === message.turn && (message.x || message.y) ? { x: message.x, y: message.y } : null; break;
    case 'shot': {
      const course = room?.match && courses[room.match.courses[room.match.hole]! - 1];
      playback = new Playback(message, course ? course.par : 0);
      remotePull = null;
      break;
    }
    case 'error':
      toast(message.message);
      if (invite && !room) { invite = null; showHome(); }
      break;
  }
}
/** An invitation is accepted by itself only once. */
const tried = new Set<string>();

const net = new Net(() => profile, receive, status => {
  if (status === 'open') toast('');
  else if (status === 'connecting') toast('Conexão perdida. Reconectando…', null);
  else if (status === 'replaced') blockedScreen('Jogo aberto em outra aba', 'Esta partida continua na outra aba ou janela.', 'Jogar nesta aba');
  else blockedScreen('Há uma versão nova do jogo', 'Atualize a página para continuar.', 'Atualizar');
});

window.addEventListener('hashchange', () => {
  const code = readInvite();
  if (!code || room) return;
  invite = code;
  if (profile.name) actions.join(code); else showHome();
});
for (const event of ['pointerdown', 'keydown']) window.addEventListener(event, unlockSound, { capture: true });

// ---- Drawing ----

const contains = (points: Point[], x: number, y: number) => points.every((a, i) => {
  const b = points[(i + 1) % points.length]!;
  return (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]) <= 0.05;
});

/**
 * The view turns a little at every shot, as in the original. On a tall screen it also keeps the
 * way to the hole close to upright, where the course fits much larger. Pulls travel in course
 * axes, so each screen is free to look from its own side.
 */
function turnYaw(course: Course, ball: PlayerView, yaw: number): number {
  if (view.height < view.width * 1.2) return yaw;
  const toHole = Math.atan2(course.target[1] - ball.y, course.target[0] - ball.x);
  const tilt = toHole - yaw - Math.PI / 2; // from the vertical of the screen
  const folded = tilt - Math.PI * Math.round(tilt / Math.PI); // up or down are equally good
  return yaw + folded * 2 / 3;
}

/** What matters to the current player: the ball, the hole and the pieces of course around them. */
function framing(course: Course, ball: Point): Point[] {
  const surface = course.surfaces.filter(s => [ball, course.target].some(p => contains(s.points, p[0], p[1])));
  return [ball, course.target, [course.target[0], course.target[1], course.target[2] + 38], ...surface.flatMap(s => s.points)];
}

const overlay = $<SVGSVGElement>('#aim');
const [guide, tether] = overlay.querySelectorAll('line') as unknown as [SVGLineElement, SVGLineElement];
const knob = overlay.querySelector('circle')!;
const line = (element: SVGLineElement, a: Screen, b: Screen) => {
  element.setAttribute('x1', `${a.x}`); element.setAttribute('y1', `${a.y}`);
  element.setAttribute('x2', `${b.x}`); element.setAttribute('y2', `${b.y}`);
};
function drawAim(from: Screen | null, drag: Screen | null, color: string): void {
  overlay.classList.toggle('visible', !!from && !!drag);
  if (!from || !drag) return;
  overlay.style.color = color;
  const end = { x: from.x + drag.x, y: from.y + drag.y };
  line(tether, from, end);
  line(guide, from, { x: from.x - drag.x * 0.6, y: from.y - drag.y * 0.6 });
  knob.setAttribute('cx', `${end.x}`); knob.setAttribute('cy', `${end.y}`);
}

const labels = $<HTMLElement>('#labels');
const tags = new Map<string, HTMLElement>();
function drawLabels(items: { player: PlayerView; at: Screen }[]): void {
  for (const [id, tag] of tags) if (!items.some(i => i.player.id === id)) { tag.remove(); tags.delete(id); }
  const placed: { x: number; y: number }[] = [];
  for (const { player, at } of items) {
    let tag = tags.get(player.id);
    if (!tag) { tag = h('span', {}); tags.set(player.id, tag); labels.append(tag); }
    if (tag.textContent !== player.name) tag.textContent = player.name;
    tag.style.color = player.color;
    let y = at.y - 30;
    const half = tag.offsetWidth / 2 + 4, x = Math.min(view.width - half, Math.max(half, at.x));
    while (placed.some(p => Math.abs(p.x - x) < 110 && Math.abs(p.y - y) < 20)) y -= 20;
    placed.push({ x, y });
    tag.style.transform = `translate(-50%, -50%) translate(${Math.round(x)}px, ${Math.round(y)}px)`;
  }
}

/** First screen, waiting room and results: the balls lined up on the first tee. */
function drawShowcase(now: number, seconds: number): void {
  const course = courses[0]!, [x, , z] = course.start;
  const people = room ? room.players.filter(p => !p.left) : [{ id: 'me', color: profile.color }];
  const looks = people.map(({ id, color }, i): BallLook => ({ id, color, x, y: ((people.length - 1) / 2 - i) * 13, z, ghost: false }));
  view.setCourse(course);
  view.zoom = 1;
  view.yaw = -Math.PI / 2 + (calm.matches ? 0.35 : 0.35 + Math.sin(now / 5000) * 0.25);
  const narrow = view.width < 860;
  const stage = document.querySelector('.you')?.getBoundingClientRect();
  view.insets = !stage ? { top: 0, bottom: 0, left: 0, right: 0 }
    : narrow ? { top: 56, bottom: Math.max(0, view.height - stage.top), left: 0, right: 0 }
      : { top: 90, bottom: Math.max(0, view.height - stage.top), left: stage.left, right: view.width - stage.right };
  const half = Math.max(1, looks.length) * 7;
  view.frame([[x, 0, z + 4], [x, -half, z], [x, half, z]], seconds, { max: narrow ? 7 : 11 });
  view.render(looks);
  drawAim(null, null, '');
  drawLabels([]);
}

const percent = (value: number) => `${Math.round(Math.min(100, value))}%`;

function speak(player: PlayerView | null, now: number): void {
  if (!game || !room?.match || !player) return;
  const { match } = room, mine = player.id === me, course = courses[match.courses[match.hole]! - 1]!;
  if (playback) {
    const { strokes, penalty, outcome, strength } = playback.shot;
    if (!playback.finished) game.say(`${mine ? 'Você' : player.name} bateu com ${percent(strength)}`, 'Bola em jogo', false);
    else if (outcome === 'captured') {
      const title = strokes === 1 ? 'Embocou de primeira!' : strokes < course.par ? 'Embocou abaixo do par!' : 'Embocou!';
      game.say(mine ? title : `${player.name}: ${title.toLowerCase()}`, strokes === 1 ? '1 tacada' : `${strokes} tacadas`, mine);
    } else if (penalty) game.say(mine ? 'Limite de tacadas' : `${player.name} chegou ao limite de tacadas`, 'A pista vale 9.', false);
    else if (outcome === 'bounceLimit') game.say('Rebotes demais', 'A bola volta para a saída.', false);
    return;
  }
  if (mine && sentTurn === match.turn) return; // the answer to the shot is on its way
  if (match.timedOut) { game.say(mine ? 'Seu tempo acabou' : `O tempo de ${player.name} acabou`, 'Conta uma tacada.', false); return; }
  const left = clockEnd === null ? Infinity : Math.max(0, Math.ceil((clockEnd - now) / 1000));
  const clock = left <= 20 ? `${left} s para bater` : '';
  if (!mine && remotePull) { game.say(`${player.name} mira com ${percent(Math.hypot(remotePull.x, remotePull.y) / MAX_PULL * 100)}`, clock, false); return; }
  if (!mine) { game.say(`Vez de ${player.name}`, player.connected ? clock : 'Esperando a conexão voltar', false); return; }
  if (left <= 10 && !clockWarned) { clockWarned = true; chime(); }
  if (aim.drag) game.say(aim.weak ? 'Solte para cancelar' : `Força ${percent(aim.strength * 100)}`, aim.weak ? '' : clock || 'Solte para bater', true);
  else game.say('Sua vez', clock || (coarse.matches ? 'Arraste para trás e solte. Zoom com dois dedos deixa a força mais precisa.'
    : 'Arraste para trás e solte, ou use as setas e Enter. Zoom com a roda deixa a força mais precisa.'), true);
}

function drawGame(now: number, seconds: number): void {
  const { match, players } = room!, course = courses[match!.courses[match!.hole]! - 1]!;
  if (swing) {
    const t = Math.min(1, (now - swing.start) / swing.duration);
    view.yaw = swing.from + (swing.to - swing.from) * t * t * (3 - 2 * t);
    if (t === 1) swing = null;
  }
  playback?.runCues();
  const looks: BallLook[] = [], names: { player: PlayerView; at: Screen }[] = [];
  let focus: Point = course.start;
  const active = activePlayer();
  for (const player of players) {
    const isActive = player === active, rolling = isActive ? playback : null;
    const spot = rolling ? rolling.sample(course.target) : player.captured || player.left ? null : { point: [player.x, player.y, player.z] as Point };
    if (isActive) focus = rolling ? rolling.position() : [player.x, player.y, player.z];
    // Balls that have not left the tee would only pile up there.
    if (!spot || (!isActive && (player.strokes === 0 || player.left))) continue;
    const [x, y, z] = spot.point;
    looks.push({ id: player.id, color: player.color, x, y, z, ghost: !isActive, clipZ: 'clipZ' in spot ? spot.clipZ : undefined });
  }

  const box = canvas.getBoundingClientRect(), side = game!.side.getBoundingClientRect();
  const stacked = side.width > box.width * 0.6; // phone in portrait: the scoreboard is a strip on top
  view.insets = {
    top: Math.max(game!.top.getBoundingClientRect().bottom, stacked ? side.bottom : 0) + 8, left: 0,
    right: stacked ? 0 : box.width - side.left, bottom: box.height - game!.bottom.getBoundingClientRect().top + 8,
  };
  const points = framing(course, focus);
  if (playback && !playback.finished) points.push(playback.position(25));
  // While aiming the ground must hold still under the finger, once the turn of the camera ends.
  if (!aim.drag || swing) view.frame(points, seconds, { max: 2.6 });
  view.render(looks);

  for (const look of looks)
    if (look.ghost) names.push({ player: players.find(p => p.id === look.id)!, at: view.project(look.x, look.y, look.z + BALL_RADIUS) });
  drawLabels(names);
  const from = view.project(focus[0], focus[1], focus[2] + BALL_RADIUS);
  const drag = playback ? null : aim.drag && !aim.weak ? aim.drag : remotePull ? aim.dragFor(remotePull) : null;
  drawAim(from, drag, active?.color ?? '#fff');
  speak(active, now);
}

let last = performance.now();
function tick(now: number): void {
  requestAnimationFrame(tick);
  const seconds = Math.min(0.1, Math.max(0, (now - last) / 1000));
  last = now;
  document.body.classList.toggle('aiming', !!canAim());
  sendAim(performance.now());
  if (room?.status === 'playing' && game) drawGame(performance.now(), seconds); else drawShowcase(now, seconds);
}

showHome();
requestAnimationFrame(tick);
