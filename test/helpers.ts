import { env, exports } from 'cloudflare:workers';
import { expect } from 'vitest';

export const BASE = 'https://rps.test';

export interface Credentials {
  id: string;
  secret: string;
}

// Every request comes from a new visitor, unless it says otherwise, so that tests
// don't run into the rate limit.
export function request(path: string, init?: RequestInit): Promise<Response> {
  const request = new Request(BASE + path, init);
  if (!request.headers.has('CF-Connecting-IP')) {
    request.headers.set('CF-Connecting-IP', crypto.randomUUID());
  }
  return exports.default.fetch(request);
}

export function post(path: string, body: unknown, headers?: HeadersInit): Promise<Response> {
  return request(path, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers });
}

export async function newPlayer(username: string): Promise<Credentials & { display_name: string }> {
  const response = await post('/api/players', { username });
  expect(response.status).toBe(201);
  return response.json();
}

export const playerCredentials = ({ id, secret }: Credentials) => ({ player_id: id, player_secret: secret });
export const gameCredentials = ({ id, secret }: Credentials) => ({ game_id: id, game_secret: secret });

export async function newGame(host: Credentials): Promise<Credentials> {
  const response = await post('/api/games', playerCredentials(host));
  expect(response.status).toBe(201);
  return response.json();
}

export const gameStub = ({ id }: Credentials) => exports.RpsGame.get(exports.RpsGame.idFromString(id));

// Makes a player look inactive for the given time.
export async function agePlayer({ id }: Credentials, ms: number): Promise<void> {
  await env.DB.prepare('UPDATE players SET last_active_at = ? WHERE id = ?').bind(Date.now() - ms, id).run();
}

export interface Message {
  type: string;
  request_id?: string;
  payload: any;
}

const WAIT = 2000;

// A WebSocket client that keeps what it receives until a test asks for it.
export class Client {
  #messages: Message[] = [];
  #closed: number | null = null;
  #wake = () => {};

  static async open(gameId: string, headers: Record<string, string> = {}): Promise<Client> {
    const response = await request(`/ws/${gameId}`, { headers: { Upgrade: 'websocket', ...headers } });
    expect(response.status).toBe(101);
    return new Client(response.webSocket!);
  }

  // Opens a WebSocket, authenticates and connects. Drops the replies.
  static async join(game: Credentials, player: Credentials): Promise<Client> {
    const client = await Client.open(game.id);
    await client.ok('player::authenticate', playerCredentials(player));
    await client.ok('game::connect', { game_secret: game.secret });
    return client;
  }

  private constructor(readonly ws: WebSocket) {
    ws.accept();
    ws.addEventListener('message', ({ data }) => {
      this.#messages.push(JSON.parse(data as string));
      this.#wake();
    });
    ws.addEventListener('close', ({ code }) => {
      this.#closed = code;
      this.#wake();
    });
  }

  send(action: string, payload?: unknown, request_id?: string) {
    this.ws.send(JSON.stringify({ action, request_id, payload }));
  }

  async #until<T>(what: string, check: () => T | undefined): Promise<T> {
    const deadline = Date.now() + WAIT;
    while (true) {
      const value = check();
      if (value !== undefined) {
        return value;
      }
      const left = deadline - Date.now();
      if (left <= 0) {
        throw new Error(`timed out waiting for ${what}`);
      }
      await new Promise<void>((resolve) => {
        this.#wake = resolve;
        setTimeout(resolve, left);
      });
    }
  }

  next(): Promise<Message> {
    return this.#until('a message', () => this.#messages.shift());
  }

  // Returns the payload of the next message, which must be of this type.
  async expect(type: string): Promise<any> {
    const message = await this.next();
    expect(message).toMatchObject({ type });
    return message.payload;
  }

  async ok(action: string, payload?: unknown): Promise<any> {
    this.send(action, payload, 'r');
    const message = await this.next();
    expect(message).toMatchObject({ type: `${action}::ok`, request_id: 'r' });
    return message.payload;
  }

  async error(action: string, payload?: unknown): Promise<string> {
    this.send(action, payload, 'r');
    const message = await this.next();
    expect(message).toMatchObject({ type: 'error', request_id: 'r' });
    return message.payload.code;
  }

  closeCode(): Promise<number> {
    return this.#until('the connection to close', () => this.#closed ?? undefined);
  }

  // Fails if anything has arrived that the test didn't expect.
  async expectQuiet() {
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(this.#messages).toEqual([]);
  }
}
