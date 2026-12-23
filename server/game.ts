// One Durable Object per game. It holds the game's state and the WebSockets of
// everyone playing it, and deletes itself once nobody has played for a while.
//
// The object sleeps between messages, and its connections stay open. Sleeping
// clears everything in memory, so state belongs in storage, or in a WebSocket's
// attachment if it is about that connection.
//
// Only `authenticate` waits for anything outside the object. Every other action
// runs from start to finish without an `await`, so two can never overlap.
import { DurableObject } from 'cloudflare:workers';
import { authenticatePlayer, touchPlayer, TOUCH_INTERVAL } from './players.ts';
import {
  close, declineRematch, join, newState, otherSeat, parseMove, playMove, rematch, RuleError, visibleMove,
  type Seat, type State,
} from './rules.ts';
import { hashSecret } from './secrets.ts';

export const GAME_TTL = 24 * 60 * 60 * 1000;
const AUTH_TIMEOUT = 10_000;
const MAX_MESSAGE_BYTES = 4096;

export const CloseCode = {
  TOO_BIG: 1009,
  REPLACED: 4000,
  AUTH_TIMEOUT: 4001,
  PLAYER_EXPIRED: 4002,
  GAME_EXPIRED: 4003,
  GAME_CLOSED: 4005,
  GAME_NOT_FOUND: 4006,
} as const;

// A copy of the player, so that showing a name doesn't need D1.
interface SeatedPlayer {
  id: string;
  displayName: string;
}

interface Game {
  secretHash: string;
  players: { HOST: SeatedPlayer; GUEST: SeatedPlayer | null };
  state: State;
  lastActiveAt: number;
}

// What we remember about a WebSocket. `player` is set by player::authenticate
// and `seat` by game::connect.
interface Connection {
  player?: SeatedPlayer;
  touchedAt?: number;
  seat?: Seat;
}

type Payload = Record<string, unknown>;

const actionError = (code: string, message: string) => new RuleError(code, message);

// Browsers can't read a failed handshake, so a refusal is a connection that
// opens and closes straight away with a code.
export function refuseWebSocket(code: number, reason: string): Response {
  const { 0: client, 1: server } = new WebSocketPair();
  server.accept();
  server.close(code, reason);
  return new Response(null, { status: 101, webSocket: client });
}

export class RpsGame extends DurableObject<Env> {
  // The last unfinished message of each connection.
  #queue = new WeakMap<WebSocket, Promise<void>>();
  // A running timer keeps the object awake, so each is cleared once it has no use.
  #authTimers = new WeakMap<WebSocket, ReturnType<typeof setTimeout>>();

  // Called by the Worker

  async create(host: SeatedPlayer, secretHash: string): Promise<void> {
    const now = Date.now();
    this.#save({ secretHash, players: { HOST: host, GUEST: null }, state: newState(), lastActiveAt: now });
    await this.ctx.storage.setAlarm(now + GAME_TTL);
  }

  // Returns null if the secret is wrong or the game doesn't exist.
  summary(secret: string): { status: State['status']; hostDisplayName: string } | null {
    const game = this.#load();
    if (!game || hashSecret(secret) !== game.secretHash) {
      return null;
    }
    return { status: game.state.status, hostDisplayName: game.players.HOST.displayName };
  }

  // Opens a WebSocket
  override fetch(): Response {
    const game = this.#load();
    if (!game) {
      return refuseWebSocket(CloseCode.GAME_NOT_FOUND, 'game not found');
    }
    if (game.state.status === 'CLOSED') {
      return refuseWebSocket(CloseCode.GAME_CLOSED, 'game closed');
    }
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    this.#authTimers.set(server, setTimeout(() => {
      server.close(CloseCode.AUTH_TIMEOUT, 'authentication timeout');
    }, AUTH_TIMEOUT));
    return new Response(null, { status: 101, webSocket: client });
  }

  // Called by the runtime

  override webSocketMessage(ws: WebSocket, data: string | ArrayBuffer): Promise<void> {
    // Keeps a connection's actions in order while player::authenticate waits for D1.
    const done = (this.#queue.get(ws) ?? Promise.resolve()).then(() => this.#receive(ws, data));
    this.#queue.set(ws, done);
    return done;
  }

  override webSocketClose(ws: WebSocket): void {
    this.#disconnect(ws);
    ws.close();
  }

  override webSocketError(ws: WebSocket): void {
    this.#disconnect(ws);
  }

  override async alarm(): Promise<void> {
    const game = this.#load();
    if (!game) {
      return;
    }
    // Moving the alarm on every action would double the writes.
    const expiresAt = game.lastActiveAt + GAME_TTL;
    if (Date.now() < expiresAt) {
      await this.ctx.storage.setAlarm(expiresAt);
      return;
    }
    this.#closeAll(CloseCode.GAME_EXPIRED, 'game expired');
    await this.ctx.storage.deleteAll();
  }

  // Actions

  async #receive(ws: WebSocket, data: string | ArrayBuffer): Promise<void> {
    if (ws.readyState !== WebSocket.OPEN) {
      return;
    }
    if (Buffer.byteLength(data) > MAX_MESSAGE_BYTES) {
      this.#disconnect(ws);
      ws.close(CloseCode.TOO_BIG, 'message too big');
      return;
    }
    let requestId: string | undefined;
    try {
      const message = parseMessage(data);
      requestId = message.requestId;
      await this.#run(ws, message.action, message.payload, (payload) => {
        send(ws, `${message.action}::ok`, payload, requestId);
      });
    } catch (error) {
      if (error instanceof RuleError) {
        send(ws, 'error', { code: error.code, message: error.message }, requestId);
      } else {
        console.error('action failed', error);
        send(ws, 'error', { code: 'internal', message: 'internal error' }, requestId);
      }
    }
  }

  // Every action calls `reply` once, before sending any events, or throws.
  async #run(ws: WebSocket, action: string, payload: Payload, reply: (payload: object) => void): Promise<void> {
    switch (action) {
      case 'player::authenticate':
        return this.#authenticate(ws, payload, reply);
      case 'game::connect':
        return this.#connect(ws, payload, reply);
      case 'game::move':
        return this.#move(ws, payload, reply);
      case 'game::rematch':
        return this.#rematch(ws, reply);
      case 'game::rematch_decline':
        return this.#declineRematch(ws, reply);
      case 'game::leave':
        return this.#leave(ws, reply);
      default:
        throw actionError('unknown_action', 'unknown action');
    }
  }

  async #authenticate(ws: WebSocket, payload: Payload, reply: (payload: object) => void): Promise<void> {
    const id = stringField(payload, 'player_id');
    const secret = stringField(payload, 'player_secret');
    if (connectionOf(ws).player) {
      throw actionError('already_authenticated', 'connection is already authenticated');
    }
    const player = await authenticatePlayer(this.env.DB, id, secret);
    if (!player) {
      throw actionError('invalid_credentials', 'invalid player credentials');
    }
    if (ws.readyState !== WebSocket.OPEN) {
      return;
    }
    clearTimeout(this.#authTimers.get(ws));
    const { displayName } = player;
    setConnection(ws, { player: { id, displayName }, touchedAt: Date.now() });
    reply({ player_id: id, display_name: displayName });

    for (const other of this.ctx.getWebSockets()) {
      if (other !== ws && connectionOf(other).player?.id === id) {
        send(other, 'connection::replaced', {});
        this.#disconnect(other);
        other.close(CloseCode.REPLACED, 'replaced by a newer connection');
      }
    }
  }

  #connect(ws: WebSocket, payload: Payload, reply: (payload: object) => void): void {
    const secret = stringField(payload, 'game_secret');
    const connection = connectionOf(ws);
    const { player } = connection;
    if (!player) {
      throw actionError('not_authenticated', 'authenticate first');
    }
    const game = this.#load();
    if (!game || hashSecret(secret) !== game.secretHash) {
      throw actionError('invalid_game_credentials', 'invalid game credentials');
    }

    let seat: Seat;
    if (game.players.HOST.id === player.id) {
      seat = 'HOST';
    } else if (game.players.GUEST?.id === player.id) {
      seat = 'GUEST';
    } else if (game.players.GUEST) {
      throw actionError('game_full', 'game already has two players');
    } else {
      seat = 'GUEST';
      game.state = join(game.state);
      game.players.GUEST = player;
    }
    this.#recordActivity(ws, game);
    setConnection(ws, { ...connection, seat });

    reply(this.#snapshot(game, seat));
    if (!connection.seat) {
      this.#sendOpponent(seat, 'game::opponent_connected', { seat });
      this.#sendOpponent(seat, 'game::state', this.#snapshot(game, otherSeat(seat)));
    }
  }

  #move(ws: WebSocket, payload: Payload, reply: (payload: object) => void): void {
    const { game, seat } = this.#seated(ws);
    game.state = playMove(game.state, seat, parseMove(payload.move));
    this.#recordActivity(ws, game);
    reply({});
    this.#broadcastState(game);
  }

  #rematch(ws: WebSocket, reply: (payload: object) => void): void {
    const { game, seat } = this.#seated(ws);
    game.state = rematch(game.state, seat);
    this.#recordActivity(ws, game);
    reply({});
    if (game.state.status !== 'ACTIVE') {
      this.#sendOpponent(seat, 'game::rematch_requested', { by: seat });
    }
    this.#broadcastState(game);
  }

  #declineRematch(ws: WebSocket, reply: (payload: object) => void): void {
    const { game, seat } = this.#seated(ws);
    game.state = declineRematch(game.state, seat);
    this.#recordActivity(ws, game);
    reply({});
    this.#sendOpponent(seat, 'game::rematch_declined', { by: seat });
    this.#broadcastState(game);
  }

  // The closed game is kept until it expires, so that an old invite can say
  // that the game has ended.
  #leave(ws: WebSocket, reply: (payload: object) => void): void {
    const { game, seat } = this.#seated(ws);
    game.state = close(game.state);
    this.#recordActivity(ws, game);
    reply({});
    this.#sendOpponent(seat, 'game::closed', { reason: 'left', by: seat });
    this.#sendOpponent(seat, 'game::state', this.#snapshot(game, otherSeat(seat)));
    this.#closeAll(CloseCode.GAME_CLOSED, 'game closed');
  }

  // Storage

  #load(): Game | undefined {
    return this.ctx.storage.kv.get<Game>('game');
  }

  #save(game: Game): void {
    this.ctx.storage.kv.put('game', game);
  }

  #recordActivity(ws: WebSocket, game: Game): void {
    const now = Date.now();
    game.lastActiveAt = now;
    this.#save(game);

    const connection = connectionOf(ws);
    if (connection.player && now - (connection.touchedAt ?? 0) > TOUCH_INTERVAL) {
      setConnection(ws, { ...connection, touchedAt: now });
      this.ctx.waitUntil(this.#touch(ws, connection.player.id));
    }
  }

  async #touch(ws: WebSocket, playerId: string): Promise<void> {
    if (!(await touchPlayer(this.env.DB, playerId))) {
      this.#disconnect(ws);
      ws.close(CloseCode.PLAYER_EXPIRED, 'player expired');
    }
  }

  // Connections

  #seated(ws: WebSocket): { game: Game; seat: Seat } {
    const { player, seat } = connectionOf(ws);
    if (!player) {
      throw actionError('not_authenticated', 'authenticate first');
    }
    const game = this.#load();
    if (!seat || !game) {
      throw actionError('not_in_game', 'connection is not attached to a game');
    }
    return { game, seat };
  }

  #inSeat(seat: Seat): WebSocket | undefined {
    return this.ctx.getWebSockets()
      .find((ws) => ws.readyState === WebSocket.OPEN && connectionOf(ws).seat === seat);
  }

  #sendOpponent(seat: Seat, type: string, payload: object): void {
    const opponent = this.#inSeat(otherSeat(seat));
    if (opponent) {
      send(opponent, type, payload);
    }
  }

  #broadcastState(game: Game): void {
    for (const seat of ['HOST', 'GUEST'] as const) {
      const ws = this.#inSeat(seat);
      if (ws) {
        send(ws, 'game::state', this.#snapshot(game, seat));
      }
    }
  }

  // Frees the connection's seat and tells the opponent. Safe to call twice.
  #disconnect(ws: WebSocket): void {
    const { seat } = connectionOf(ws);
    setConnection(ws, {});
    clearTimeout(this.#authTimers.get(ws));
    if (seat) {
      this.#sendOpponent(seat, 'game::opponent_disconnected', { seat });
    }
  }

  #closeAll(code: number, reason: string): void {
    for (const ws of this.ctx.getWebSockets()) {
      setConnection(ws, {});
      ws.close(code, reason);
    }
  }

  #snapshot(game: Game, you: Seat) {
    const view = (seat: Seat) => {
      const player = game.players[seat];
      return player && {
        player_id: player.id,
        display_name: player.displayName,
        connected: this.#inSeat(seat) !== undefined,
        locked_in: game.state.moves[seat] !== null,
        move: visibleMove(game.state, you, seat),
        wins: game.state.wins[seat],
      };
    };
    return {
      game_id: this.ctx.id.toString(),
      status: game.state.status,
      game_state: game.state.result,
      you,
      host: view('HOST'),
      guest: view('GUEST'),
      draws: game.state.draws,
    };
  }
}

const connectionOf = (ws: WebSocket): Connection => ws.deserializeAttachment() ?? {};
const setConnection = (ws: WebSocket, connection: Connection) => ws.serializeAttachment(connection);

function send(ws: WebSocket, type: string, payload: object, requestId?: string): void {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ type, request_id: requestId, payload }));
  }
}

function parseMessage(data: string | ArrayBuffer): { action: string; requestId?: string; payload: Payload } {
  if (typeof data !== 'string') {
    throw actionError('bad_request', 'only text frames are accepted');
  }
  let message: any;
  try {
    message = JSON.parse(data);
  } catch {
    // Handled below, like any other value that isn't an object.
  }
  const requestId = message?.request_id ?? undefined;
  const payload = message?.payload ?? {};
  if (
    !message?.action || typeof message.action !== 'string'
    || (requestId !== undefined && typeof requestId !== 'string')
    || typeof payload !== 'object'
  ) {
    throw actionError('bad_request', 'malformed message');
  }
  return { action: message.action, requestId, payload };
}

function stringField(payload: Payload, name: string): string {
  const value = payload[name] ?? '';
  if (typeof value !== 'string') {
    throw actionError('bad_request', 'malformed payload');
  }
  return value;
}
