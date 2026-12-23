// Talks to the server: HTTP, the WebSocket, and reconnecting. Nothing in here
// knows about the page. The API is documented in docs/API.md.
import type { Move, Result, Seat, Status } from '../server/rules.ts';
import type { Credentials, Player } from './storage.ts';

export type { Move, Seat, Status };

export interface PlayerView {
  player_id: string;
  display_name: string;
  connected: boolean;
  locked_in: boolean;
  move: Move | null; // hidden while the opponent may still choose
  wins: number;
}

export interface Snapshot {
  game_id: string;
  status: Status;
  game_state: Result;
  you: Seat;
  host: PlayerView;
  guest: PlayerView | null;
  draws: number;
}

// `code` is the server's error code, or one of ours: `unreachable`, `timeout`
// and `connection_lost`.
export class ServerError extends Error {
  constructor(readonly code: string, readonly status?: number) {
    super(code);
  }
}

const REQUEST_TIMEOUT = 10_000;
const REPLY_TIMEOUT = 5_000;
const FIRST_RETRY = 500;
const LONGEST_RETRY = 15_000;
const CHECK_INTERVAL = 10_000;
const ATTEMPTS_BEFORE_GIVING_UP = 3;

async function post<T>(path: string, body: unknown): Promise<T> {
  let response: Response;
  let data: any;
  try {
    response = await fetch(`/api${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT),
    });
    data = await response.json();
  } catch {
    throw new ServerError('unreachable');
  }
  if (!response.ok) {
    throw new ServerError(data?.error?.code ?? 'unreachable', response.status);
  }
  return data;
}

const playerCredentials = ({ id, secret }: Credentials) => ({ player_id: id, player_secret: secret });
const gameCredentials = ({ id, secret }: Credentials) => ({ game_id: id, game_secret: secret });

export async function createPlayer(username: string): Promise<Player> {
  const { id, secret, display_name } = await post<Player>('/players', { username });
  return { id, secret, display_name };
}

export function verifyPlayer(player: Credentials): Promise<unknown> {
  return post('/players/verify', playerCredentials(player));
}

export async function createGame(player: Credentials): Promise<Credentials> {
  const { id, secret } = await post<Credentials>('/games', playerCredentials(player));
  return { id, secret };
}

export function verifyGame(game: Credentials): Promise<{ status: Status; host_display_name: string }> {
  return post('/games/verify', gameCredentials(game));
}

interface PendingReply {
  resolve(payload: any): void;
  reject(error: ServerError): void;
  timer: number;
}

// One WebSocket, for one game. Matches replies to actions, and reports its end
// exactly once.
class Socket {
  authenticated = false;
  readonly opened: Promise<void>;

  #ws: WebSocket;
  #pending = new Map<string, PendingReply>();
  #nextId = 1;
  #onClose: (code: number) => void;

  constructor(gameId: string, onEvent: (type: string, payload: any) => void, onClose: (code: number) => void) {
    this.#ws = new WebSocket(`/ws/${encodeURIComponent(gameId)}`);
    this.#onClose = onClose;
    this.opened = new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new ServerError('timeout')), REQUEST_TIMEOUT);
      this.#ws.onopen = () => {
        clearTimeout(timer);
        resolve();
      };
      this.#ws.onclose = ({ code }) => {
        clearTimeout(timer);
        this.#onClose(code);
        this.#rejectPending();
        reject(new ServerError('connection_lost'));
      };
    });
    this.#ws.onmessage = ({ data }) => {
      const { type, request_id, payload } = JSON.parse(data);
      if (request_id === undefined) {
        onEvent(type, payload);
        return;
      }
      const reply = this.#pending.get(request_id);
      if (!reply) {
        return;
      }
      this.#pending.delete(request_id);
      clearTimeout(reply.timer);
      if (type === 'error') {
        reply.reject(new ServerError(payload.code));
      } else {
        reply.resolve(payload);
      }
    };
  }

  send(action: string, payload: object): Promise<any> {
    return new Promise((resolve, reject) => {
      if (this.#ws.readyState !== WebSocket.OPEN) {
        reject(new ServerError('connection_lost'));
        return;
      }
      const request_id = String(this.#nextId++);
      const timer = window.setTimeout(() => {
        this.#pending.delete(request_id);
        reject(new ServerError('timeout'));
      }, REPLY_TIMEOUT);
      this.#pending.set(request_id, { resolve, reject, timer });
      this.#ws.send(JSON.stringify({ action, request_id, payload }));
    });
  }

  // Closes without calling `onClose`. A dead connection can take minutes to
  // report its own end, so nobody should wait for it.
  close() {
    this.#onClose = () => {};
    this.#ws.onmessage = null;
    this.#ws.close();
    this.#rejectPending();
  }

  #rejectPending() {
    for (const { reject, timer } of this.#pending.values()) {
      clearTimeout(timer);
      reject(new ServerError('connection_lost'));
    }
    this.#pending.clear();
  }
}

// Ends a game that isn't the current one, over a connection of its own.
export async function leaveGame(player: Credentials, game: Credentials): Promise<void> {
  const socket = new Socket(game.id, () => {}, () => {});
  try {
    await socket.opened;
    await socket.send('player::authenticate', playerCredentials(player));
    await socket.send('game::connect', { game_secret: game.secret });
    await socket.send('game::leave', {});
  } finally {
    socket.close();
  }
}

export interface GameClientHandlers<Target extends Credentials> {
  // Picks the game to join. Runs before every connection.
  chooseGame(): Promise<Target>;
  joined(target: Target, snapshot: Snapshot): void;
  // The game can't be joined: `invalid_game_credentials`, `game_closed` or `game_full`.
  rejected(target: Target, code: string): void;
  event(type: string, payload: any): void;
  // The connection was lost and is being reopened.
  dropped(): void;
  // Gave up. Only happens before the game was ever joined, or after a bug.
  unreachable(): void;
  // The player is invalid or expired.
  signedOut(): void;
  // The player connected somewhere else.
  replaced(): void;
  // The current game expired.
  expired(): void;
}

const REJECTIONS = ['invalid_game_credentials', 'game_full'];

// Keeps a player connected to one game at a time. Every game has its own
// address, so each one needs a new connection.
export class GameClient<Target extends Credentials> {
  #handlers: GameClientHandlers<Target>;
  #player: Player | null = null;
  #target: Target | null = null;
  #socket: Socket | null = null;
  // Counts connections, so that work begun on an earlier one can tell.
  #run = 0;
  // Whether we should be in a game, and so whether a lost connection matters.
  #wanted = false;
  // Whether we have been in the game since `enter`.
  #joined = false;
  #failures = 0;
  #retryTimer: number | undefined;
  #checkTimer: number | undefined;

  constructor(handlers: GameClientHandlers<Target>) {
    this.#handlers = handlers;
  }

  // Joins the game picked by `chooseGame`.
  enter(player: Player) {
    this.#player = player;
    this.#wanted = true;
    this.#joined = false;
    this.#failures = 0;
    this.#connect();
  }

  // Asks for a fresh snapshot, which arrives through `joined`.
  refresh() {
    if (this.#wanted && this.#socket?.authenticated) {
      this.#attempt((run) => this.#join(run));
    }
  }

  // Call when the page becomes visible or the network returns. Reconnects now
  // instead of waiting, or checks that an open connection isn't really dead.
  wake() {
    if (this.#retryTimer !== undefined) {
      this.#connect();
    } else if (this.#joined) {
      this.refresh();
    }
  }

  // Sends a game action. It is never resent: after a lost connection, the next
  // snapshot shows whether it counted.
  async act(action: string, payload: object = {}): Promise<void> {
    const socket = this.#socket;
    if (!socket?.authenticated) {
      throw new ServerError('connection_lost');
    }
    try {
      await socket.send(action, payload);
    } catch (error) {
      if (codeOf(error) === 'timeout' && socket === this.#socket) {
        this.#retry();
      }
      throw error;
    }
  }

  // Leaves the connection, because the game is over or the page is starting again.
  stop() {
    this.#wanted = false;
    this.#joined = false;
    this.#disconnect();
  }

  #disconnect() {
    this.#run++;
    this.#socket?.close();
    this.#socket = null;
    clearTimeout(this.#retryTimer);
    this.#retryTimer = undefined;
    clearTimeout(this.#checkTimer);
  }

  #connect() {
    this.#disconnect();
    this.#attempt(async (run) => {
      const target = await this.#handlers.chooseGame();
      if (run !== this.#run) {
        return;
      }
      const socket = new Socket(
        target.id,
        (type, payload) => this.#handlers.event(type, payload),
        (code) => this.#handleClose(code),
      );
      this.#target = target;
      this.#socket = socket;
      await socket.opened;
      await socket.send('player::authenticate', playerCredentials(this.#player!));
      socket.authenticated = true;
      await this.#join(run);
    });
  }

  async #join(run: number) {
    const target = this.#target!;
    const snapshot: Snapshot = await this.#socket!.send('game::connect', { game_secret: target.secret });
    if (run === this.#run) {
      this.#joined = true;
      this.#failures = 0;
      this.#scheduleCheck(run);
      this.#handlers.joined(target, snapshot);
    }
  }

  // A connection can die without the browser noticing, and someone waiting for
  // their opponent sends nothing that would reveal it. So ask for a reply.
  #scheduleCheck(run: number) {
    clearTimeout(this.#checkTimer);
    this.#checkTimer = window.setTimeout(async () => {
      let code = '';
      try {
        // Always fails with `already_authenticated`. Unlike other actions, that
        // doesn't count as activity, so an open page can't keep a game from expiring.
        await this.#socket!.send('player::authenticate', {});
      } catch (error) {
        code = codeOf(error);
      }
      if (run !== this.#run) {
        return;
      }
      if (code === 'timeout') {
        this.#retry();
      } else {
        this.#scheduleCheck(run);
      }
    }, CHECK_INTERVAL);
  }

  // Runs steps that need the current connection, and deals with their failure
  // unless that connection has ended, which is handled already.
  async #attempt(steps: (run: number) => Promise<void>) {
    const run = this.#run;
    try {
      await steps(run);
    } catch (error) {
      const code = codeOf(error);
      if (run !== this.#run) {
        return;
      }
      if (code === 'invalid_credentials') {
        this.stop();
        this.#handlers.signedOut();
      } else if (REJECTIONS.includes(code)) {
        this.#reject(code);
      } else {
        this.#retry();
      }
    }
  }

  #reject(code: string) {
    this.stop();
    this.#handlers.rejected(this.#target!, code);
  }

  #handleClose(code: number) {
    switch (code) {
      case 4000:
        this.stop();
        this.#handlers.replaced();
        break;
      case 4002:
        this.stop();
        this.#handlers.signedOut();
        break;
      case 4003:
        this.stop();
        this.#handlers.expired();
        break;
      case 4005:
        this.#reject('game_closed');
        break;
      case 4006:
        this.#reject('invalid_game_credentials');
        break;
      case 1009:
        this.stop();
        this.#handlers.unreachable();
        break;
      default:
        this.#retry();
    }
  }

  #retry() {
    this.#disconnect();
    this.#failures++;
    if (!this.#joined && this.#failures >= ATTEMPTS_BEFORE_GIVING_UP) {
      this.stop();
      this.#handlers.unreachable();
      return;
    }
    const wait = FIRST_RETRY * 2 ** (this.#failures - 1) * (1 + Math.random() * 0.2);
    this.#retryTimer = window.setTimeout(() => this.#connect(), Math.min(wait, LONGEST_RETRY));
    if (this.#joined) {
      this.#handlers.dropped();
    }
  }
}

export function codeOf(error: unknown): string {
  if (error instanceof ServerError) {
    return error.code;
  }
  throw error;
}
