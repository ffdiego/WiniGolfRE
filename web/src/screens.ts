import { $, h } from './dom';
import { COLORS, COURSE_COUNTS, MAX_NAME, MAX_PLAYERS, type Course, type PlayerView, type Profile, type RoomSummary, type RoomView, type Settings } from './protocol';
import { isMuted, toggleMute } from './sound';

export interface Actions {
  profile(profile: Profile): void;
  create(settings: Settings): void;
  join(code: string): void;
  leave(): void;
  settings(settings: Settings): void;
  start(): void;
  again(): void;
}

const screen = $<HTMLElement>('#screen');
const ball = (color: string) => h('i', { className: 'ball', ball: color });
const logo = () => h('h1', { className: 'logo' }, 'wini', h('span', {}, 'golf'));
export const total = (p: PlayerView) => p.scores.reduce<number>((sum, s) => sum + (s ?? 0), 0) + (p.completed ? 0 : p.strokes);

export const coursesLabel = (count: number) => `${count} pistas`;

function soundButton(): HTMLButtonElement {
  const button = h('button', { className: 'quiet', type: 'button', onclick: () => { toggleMute(); label(); } });
  const label = () => { button.textContent = isMuted() ? 'Ligar som' : 'Desligar som'; };
  label();
  return button;
}

/** Name and color, used on the first screen and while waiting for a match. */
function profileForm(profile: Profile, taken: Set<string>, onChange: (p: Profile) => void): HTMLElement {
  const name = h('input', {
    id: 'name', value: profile.name, maxLength: MAX_NAME, placeholder: 'Seu nome', autocomplete: 'nickname', enterKeyHint: 'done',
    oninput: () => onChange({ ...profile, name: name.value.trim() }),
    onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') name.blur(); },
  });
  return h('div', { className: 'profile' },
    h('label', { htmlFor: 'name' }, 'Nome'), name,
    h('fieldset', { className: 'colors' }, h('legend', {}, 'Cor da bolinha'),
      ...COLORS.map(([hex, label]) => h('label', { className: 'swatch', title: taken.has(hex) ? `${label} (em uso)` : label },
        h('input', {
          type: 'radio', name: 'color', value: hex, checked: hex === profile.color, disabled: taken.has(hex), 'aria-label': label,
          onchange: () => onChange({ ...profile, name: name.value.trim(), color: hex }),
        }), ball(hex)))));
}

function settingsForm(settings: Settings, onChange: (s: Settings) => void): HTMLElement {
  const choice = (name: string, label: string, checked: boolean, change: Partial<Settings>) => h('label', { className: 'choice' },
    h('input', { type: 'radio', name, checked, onchange: () => onChange({ ...settings, ...change }) }), h('span', {}, label));
  return h('div', { className: 'settings' },
    h('fieldset', {}, h('legend', {}, 'Quantas pistas'), h('div', { className: 'choices' },
      ...COURSE_COUNTS.map(n => choice('count', String(n), settings.courseCount === n, { courseCount: n })))),
    h('fieldset', {}, h('legend', {}, 'Ordem'), h('div', { className: 'choices' },
      choice('order', 'Da 1 em diante', !settings.shuffled, { shuffled: false }), choice('order', 'Sorteada', settings.shuffled, { shuffled: true }))),
    h('fieldset', {}, h('legend', {}, 'Quem pode entrar'), h('div', { className: 'choices' },
      choice('access', 'Qualquer pessoa', settings.isPublic, { isPublic: true }), choice('access', 'Só com o código', !settings.isPublic, { isPublic: false }))));
}

export class HomeScreen {
  private readonly list = h('ul', { className: 'rooms' });
  private readonly actions: Actions;
  private readonly name: () => string;

  constructor(profile: () => Profile, invite: string | null, actions: Actions) {
    this.actions = actions;
    this.name = () => profile().name;
    const code = h('input', { id: 'code', placeholder: 'Código', maxLength: 5, autocomplete: 'off', autocapitalize: 'characters', spellcheck: false });
    screen.className = 'home';
    screen.replaceChildren(
      h('header', {}, logo(), soundButton()),
      h('section', { className: 'panel you' }, profileForm(profile(), new Set(), actions.profile)),
      h('section', { className: 'panel lobby' },
        invite && h('div', { className: 'invite' }, h('p', {}, 'Você recebeu um convite para a partida ', h('strong', {}, invite), '.'),
          h('button', { className: 'main', type: 'button', onclick: () => this.named(() => actions.join(invite)) }, 'Entrar na partida')),
        h('h2', {}, 'Partidas abertas'), this.list,
        h('div', { className: 'enter' },
          h('button', { className: invite ? '' : 'main', type: 'button', onclick: () => this.named(() =>
            actions.create({ isPublic: true, courseCount: 6, shuffled: false })) }, 'Criar partida'),
          h('form', { onsubmit: (e: Event) => { e.preventDefault(); if (code.value.trim()) this.named(() => actions.join(code.value)); } },
            h('label', { htmlFor: 'code', className: 'hidden' }, 'Código da partida'), code, h('button', { type: 'submit' }, 'Entrar')))));
    this.setRooms(null);
  }

  /** Asks for a name before anything that shows the player to others. */
  private named(run: () => void): void {
    if (this.name()) { run(); return; }
    $<HTMLInputElement>('#name').focus();
    toast('Escolha um nome para jogar.');
  }

  setRooms(rooms: RoomSummary[] | null): void {
    if (!rooms?.length) {
      this.list.replaceChildren(h('li', { className: 'empty' }, rooms ? 'Nenhuma partida aberta. Crie uma e chame a turma.' : 'Procurando partidas…'));
      return;
    }
    this.list.replaceChildren(...rooms.map(room => {
      const reason = room.status !== 'waiting' ? 'Em jogo' : room.players >= MAX_PLAYERS ? 'Cheia' : null;
      return h('li', {},
        h('div', {}, h('strong', {}, `Partida de ${room.host}`), h('small', {}, `${coursesLabel(room.courseCount)} · ${room.players} de ${MAX_PLAYERS} jogadores`)),
        reason ? h('span', { className: 'state' }, reason)
          : h('button', { type: 'button', 'aria-label': `Entrar na partida de ${room.host}`, onclick: () => this.named(() => this.actions.join(room.code)) }, 'Entrar'));
    }));
  }
}

export function waitingScreen(room: RoomView, me: string, profile: Profile, actions: Actions): void {
  const isHost = room.hostId === me, host = room.players.find(p => p.id === room.hostId);
  const mine = room.players.find(p => p.id === me);
  const link = `${location.origin}${location.pathname}#${room.code}`;
  const share = async () => {
    try {
      if (navigator.share && matchMedia('(pointer: coarse)').matches) await navigator.share({ title: 'WiniGolf', text: `Entre na minha partida: ${room.code}`, url: link });
      else { await navigator.clipboard.writeText(link); toast('Link copiado.'); }
    } catch (error) {
      if ((error as Error).name !== 'AbortError') toast(`Envie este link: ${link}`);
    }
  };
  // Redrawn at every change in the room: do not take the keyboard away from who is typing.
  const typing = document.activeElement?.id === 'name' ? document.activeElement as HTMLInputElement : null;
  const caret = typing?.selectionStart ?? null;
  const focused = document.activeElement instanceof HTMLInputElement && document.activeElement.type === 'radio'
    ? `input[name="${document.activeElement.name}"]:checked` : null;
  const taken = new Set(room.players.filter(p => p.id !== me).map(p => p.color));
  screen.className = 'waiting';
  screen.replaceChildren(
    h('header', {}, logo(), h('button', { className: 'quiet', type: 'button', onclick: actions.leave }, 'Sair da partida')),
    h('section', { className: 'panel you' }, profileForm({ name: profile.name, color: mine?.color ?? profile.color }, taken, actions.profile)),
    h('section', { className: 'panel lobby' },
      h('div', { className: 'code' }, h('div', {}, h('small', {}, 'Código da partida'), h('strong', {}, room.code)),
        h('button', { type: 'button', onclick: share }, 'Convidar')),
      h('h2', {}, `Jogadores (${room.players.length} de ${MAX_PLAYERS})`),
      h('ul', { className: 'players' }, ...room.players.map(p => h('li', { className: p.connected ? '' : 'away' }, ball(p.color), p.name,
        h('small', {}, [p.id === me && 'você', p.id === room.hostId && 'anfitrião', !p.connected && 'reconectando'].filter(Boolean).join(' · '))))),
      isHost ? settingsForm(room.settings, actions.settings)
        : h('p', { className: 'summary' }, `${coursesLabel(room.settings.courseCount)}, ${room.settings.shuffled ? 'ordem sorteada' : 'da 1 em diante'}`),
      isHost ? h('button', { className: 'main', type: 'button', onclick: actions.start }, room.players.length > 1 ? 'Começar partida' : 'Jogar sozinho')
        : h('p', { className: 'hint' }, `${host?.name ?? 'O anfitrião'} começa a partida quando todos estiverem prontos.`)));
  if (typing) { const input = $<HTMLInputElement>('#name'); input.value = typing.value; input.focus(); input.setSelectionRange(caret, caret); }
  else if (focused) document.querySelector<HTMLInputElement>(focused)?.focus();
}

export class GameScreen {
  readonly scores = h('ul', { className: 'scores' });
  private readonly course = h('div', { className: 'course' });
  readonly message = h('strong', { role: 'status' });
  private readonly detail = h('span', { className: 'detail' });
  readonly top = h('header', {});
  readonly side = h('aside', { className: 'panel' }, h('h2', {}, 'Placar'), this.scores);
  readonly bottom = h('footer', {}, this.message, this.detail);

  constructor(actions: Actions) {
    let sure = 0;
    const leave = h('button', { className: 'quiet', type: 'button', onclick: () => {
      if (sure) { actions.leave(); return; }
      leave.textContent = 'Sair mesmo?';
      sure = window.setTimeout(() => { sure = 0; leave.textContent = 'Sair'; }, 3000);
    } }, 'Sair');
    this.top.append(this.course, h('div', { className: 'tools' }, soundButton(), leave));
    screen.className = 'game';
    screen.replaceChildren(this.top, this.side, this.bottom);
  }

  update(room: RoomView, me: string, course: Course): void {
    const match = room.match!;
    this.course.replaceChildren(
      h('small', {}, `Pista ${match.hole + 1} de ${match.courses.length}`), h('strong', {}, course.name), h('span', { className: 'par' }, `Par ${course.par}`));
    this.scores.replaceChildren(...room.players.map(p => h('li', {
      className: [p.id === match.activeId && 'active', (p.left || !p.connected) && 'away'].filter(Boolean).join(' '),
      'aria-current': p.id === match.activeId ? 'true' : null,
    },
    ball(p.color), h('span', { className: 'name' }, p.name, p.id === me && h('small', {}, ' você')),
    p.left ? h('small', {}, 'saiu') : !p.connected ? h('small', {}, 'reconectando') : p.captured ? h('small', {}, 'embocou') : null,
    h('span', { className: 'strokes', title: 'Tacadas nesta pista' }, String(p.strokes)),
    h('span', { className: 'total', title: 'Total da partida' }, String(total(p))))));
  }

  say(message: string, detail: string, mine: boolean): void {
    if (this.message.textContent !== message) this.message.textContent = message;
    if (this.detail.textContent !== detail) this.detail.textContent = detail;
    this.bottom.classList.toggle('mine', mine);
  }
}

export function resultScreen(room: RoomView, me: string, courses: Course[], actions: Actions): void {
  const match = room.match!, isHost = room.hostId === me;
  const played = match.courses.map(id => courses[id - 1]!), par = played.reduce((sum, c) => sum + c.par, 0);
  // Who left did not finish: always after those who did.
  const ranking = [...room.players].sort((a, b) => Number(a.left) - Number(b.left) || total(a) - total(b));
  const best = ranking.filter(p => !p.left && total(p) === total(ranking[0]!));
  const place = (p: PlayerView) => p.left ? '–' : `${ranking.filter(o => !o.left && total(o) < total(p)).length + 1}º`;
  const versus = (n: number) => n === 0 ? 'no par' : n < 0 ? `${-n} abaixo do par` : `${n} acima do par`;
  const title = room.players.length === 1 ? `${total(best[0]!)} tacadas` : best.length > 1 ? `Empate entre ${best.map(p => p.name).join(' e ')}`
    : best[0]!.id === me ? 'Você venceu!' : `${best[0]!.name} venceu!`;
  screen.className = 'result';
  screen.replaceChildren(
    h('header', {}, logo(), h('button', { className: 'quiet', type: 'button', onclick: actions.leave }, 'Sair da partida')),
    h('section', { className: 'panel' },
      h('h2', {}, title),
      h('ol', { className: 'ranking' }, ...ranking.map(p => h('li', { className: p.left ? 'away' : '' },
        h('span', { className: 'place' }, place(p)), ball(p.color), h('span', { className: 'name' }, p.name, p.id === me && h('small', {}, ' você')),
        h('small', {}, p.left ? 'saiu antes do fim' : versus(total(p) - par)), p.left ? null : h('strong', {}, String(total(p)))))),
      h('div', { className: 'card', tabIndex: 0, role: 'region', 'aria-label': 'Tacadas por pista' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Pista'), ...ranking.map(p => h('th', { scope: 'col', title: p.name }, ball(p.color), h('span', { className: 'hidden' }, p.name))), h('th', { scope: 'col' }, 'Par'))),
        h('tbody', {}, ...played.map((c, i) => h('tr', {}, h('th', { scope: 'row' }, c.name),
          ...ranking.map(p => h('td', { className: (p.scores[i] ?? 99) < c.par ? 'under' : '' }, String(p.scores[i] ?? '–'))), h('td', { className: 'par' }, String(c.par))))))),
      isHost ? h('button', { className: 'main', type: 'button', onclick: actions.again }, 'Jogar de novo')
        : h('p', { className: 'hint' }, `${room.players.find(p => p.id === room.hostId)?.name ?? 'O anfitrião'} pode começar outra partida.`)));
}

export function blockedScreen(title: string, text: string, button: string): void {
  screen.className = 'blocked';
  screen.replaceChildren(h('section', { className: 'panel' }, h('h2', {}, title), h('p', {}, text),
    h('button', { className: 'main', type: 'button', onclick: () => location.reload() }, button)));
}

let toastTimer = 0;
/** Without a time the message stays until replaced or hidden with an empty text. */
export function toast(text: string, ms: number | null = 3500): void {
  const element = $<HTMLElement>('#toast');
  clearTimeout(toastTimer);
  element.textContent = text;
  element.classList.toggle('visible', text !== '');
  if (text && ms !== null) toastTimer = window.setTimeout(() => toast(''), ms);
}
