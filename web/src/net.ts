import { CLOSE_OUTDATED, CLOSE_REPLACED, PROTOCOL, type ClientMessage, type Profile, type ServerMessage } from './protocol';
import { store } from './store';

export type Status = 'connecting' | 'open' | 'replaced' | 'outdated';

/** WebSocket that introduces itself and comes back alone after a drop. */
export class Net {
  private socket: WebSocket | null = null;
  private attempts = 0;
  private retry = 0;
  private stopped = false;
  private readonly profile: () => Profile;
  private readonly onMessage: (message: ServerMessage) => void;
  private readonly onStatus: (status: Status) => void;

  constructor(profile: () => Profile, onMessage: (m: ServerMessage) => void, onStatus: (s: Status) => void) {
    this.profile = profile; this.onMessage = onMessage; this.onStatus = onStatus;
    // A phone coming back from the pocket should not wait for the retry timer.
    const hurry = () => { if (document.visibilityState === 'visible') this.connect(); };
    document.addEventListener('visibilitychange', hurry);
    window.addEventListener('online', hurry);
    this.connect();
  }

  private connect(): void {
    if (this.stopped || (this.socket && this.socket.readyState <= WebSocket.OPEN)) return;
    clearTimeout(this.retry);
    const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    this.socket = socket;
    socket.onopen = () => {
      // The tab keeps its own seat across reloads. A new tab only takes the last seat of this
      // browser if nobody is using it, so two tabs can play against each other.
      const own = store.session('token');
      this.send({ type: 'hello', protocol: PROTOCOL, token: own ?? store.get('token'), takeover: own !== null, ...this.profile() });
    };
    socket.onmessage = event => {
      const message = JSON.parse(event.data) as ServerMessage;
      if (message.type === 'welcome') {
        this.attempts = 0;
        store.set('token', message.token);
        store.setSession('token', message.token);
        this.onStatus('open');
      }
      this.onMessage(message);
    };
    socket.onclose = event => {
      if (this.socket !== socket) return;
      this.socket = null;
      if (event.code === CLOSE_REPLACED || event.code === CLOSE_OUTDATED) {
        this.stopped = true;
        this.onStatus(event.code === CLOSE_REPLACED ? 'replaced' : 'outdated');
        return;
      }
      this.onStatus('connecting');
      this.retry = window.setTimeout(() => this.connect(), Math.min(8000, 400 * 2 ** this.attempts++) * (0.7 + Math.random() * 0.6));
    };
  }

  send(message: ClientMessage): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }
}
