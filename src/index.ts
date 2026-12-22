// The Worker: answers HTTP requests, and passes each WebSocket to its game.
import { exports } from 'cloudflare:workers';
import { CloseCode, refuseWebSocket } from './game.ts';
import { authenticatePlayer, createPlayer, deleteExpiredPlayers, type Player } from './players.ts';
import { newSecret } from './secrets.ts';

export { RpsGame } from './game.ts';

const MAX_BODY_BYTES = 4096;
const USERNAME = /^[A-Za-z0-9_.-]{1,32}$/;

class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

type Handler = (request: Request, env: Env) => Promise<Response>;

const routes: Record<string, { method: string; handle: Handler }> = {
  '/players': {
    method: 'POST',
    async handle(request, env) {
      const [username] = await readStrings(request, 'username');
      const name = username.trim();
      if (!USERNAME.test(name)) {
        throw new ApiError(400, 'invalid_username', "username must be 1-32 characters of A-Z, a-z, 0-9, '_', '.', '-'");
      }
      const { secret, hash } = newSecret();
      const player = await createPlayer(env.DB, name, hash);
      if (!player) {
        throw new ApiError(409, 'username_exhausted', 'no discriminators left for this username');
      }
      return Response.json({ ...playerJson(player), secret }, { status: 201 });
    },
  },

  '/players/verify': {
    method: 'POST',
    async handle(request, env) {
      return Response.json(playerJson(await readPlayer(request, env)));
    },
  },

  '/games': {
    method: 'POST',
    async handle(request, env) {
      const { id: playerId, displayName } = await readPlayer(request, env);
      const id = exports.RpsGame.newUniqueId();
      const { secret, hash } = newSecret();
      await exports.RpsGame.get(id).create({ id: playerId, displayName }, hash);
      return Response.json({ id: id.toString(), secret }, { status: 201 });
    },
  },

  '/games/verify': {
    method: 'POST',
    async handle(request) {
      const [id, secret] = await readStrings(request, 'game_id', 'game_secret');
      const summary = await findGame(id)?.summary(secret);
      if (!summary) {
        throw new ApiError(401, 'invalid_game_credentials', 'invalid game credentials');
      }
      return Response.json({ id, status: summary.status, host_display_name: summary.hostDisplayName });
    },
  },

  '/healthz': {
    method: 'GET',
    async handle(_request, env) {
      try {
        await env.DB.prepare('SELECT 1 FROM players LIMIT 1').run();
      } catch (error) {
        console.error('health check failed', error);
        throw new ApiError(503, 'unavailable', 'database unreachable');
      }
      return Response.json({ status: 'ok' });
    },
  },
};

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin');
    const allowed = origin !== null && (origin === url.origin || env.ALLOWED_ORIGINS.includes(origin));

    const visitor = request.headers.get('CF-Connecting-IP') ?? '';
    const { success: withinLimit } = await env.RATE_LIMIT.limit({ key: visitor });

    const [, gameId] = /^\/ws\/([^/]+)$/.exec(url.pathname) ?? [];
    if (gameId) {
      if (!withinLimit) {
        return new Response('Too many requests', { status: 429 });
      }
      if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
        return new Response('Expected a WebSocket', { status: 426 });
      }
      if (origin !== null && !allowed) {
        return new Response('Origin not allowed', { status: 403 });
      }
      return findGame(gameId)?.fetch(request) ?? refuseWebSocket(CloseCode.GAME_NOT_FOUND, 'game not found');
    }

    const response = withinLimit
      ? await handleHttp(request, env, url.pathname)
      : errorJson(429, 'rate_limited', 'too many requests');
    if (allowed) {
      response.headers.set('Access-Control-Allow-Origin', origin);
      response.headers.set('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      response.headers.set('Access-Control-Allow-Headers', 'Content-Type');
    }
    response.headers.append('Vary', 'Origin');
    return response;
  },

  async scheduled(_controller, env): Promise<void> {
    console.log('expired players deleted', await deleteExpiredPlayers(env.DB));
  },
} satisfies ExportedHandler<Env>;

async function handleHttp(request: Request, env: Env, path: string): Promise<Response> {
  const route = Object.hasOwn(routes, path) ? routes[path] : undefined;
  if (!route) {
    return new Response('Not found', { status: 404 });
  }
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204 });
  }
  if (request.method !== route.method) {
    return new Response('Method not allowed', { status: 405, headers: { Allow: route.method } });
  }
  try {
    return await route.handle(request, env);
  } catch (error) {
    if (error instanceof ApiError) {
      return errorJson(error.status, error.code, error.message);
    }
    console.error('request failed', path, error);
    return errorJson(500, 'internal', 'internal server error');
  }
}

function errorJson(status: number, code: string, message: string): Response {
  return Response.json({ error: { code, message } }, { status });
}

const playerJson = ({ id, discriminator, displayName }: Player) => ({ id, discriminator, display_name: displayName });

// Reads the named fields of a JSON body. A missing field is an empty string.
async function readStrings(request: Request, ...names: string[]): Promise<string[]> {
  const malformed = () => new ApiError(400, 'bad_request', 'malformed JSON body');
  if (Number(request.headers.get('Content-Length')) > MAX_BODY_BYTES) {
    throw malformed();
  }
  const text = await request.text();
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) {
    throw malformed();
  }
  let body: any;
  try {
    body = JSON.parse(text);
  } catch {
    throw malformed();
  }
  return names.map((name) => {
    const value = body?.[name] ?? '';
    if (typeof value !== 'string') {
      throw malformed();
    }
    return value;
  });
}

async function readPlayer(request: Request, env: Env): Promise<Player> {
  const [id, secret] = await readStrings(request, 'player_id', 'player_secret');
  const player = await authenticatePlayer(env.DB, id, secret);
  if (!player) {
    throw new ApiError(401, 'invalid_credentials', 'invalid player credentials');
  }
  return player;
}

// Returns null if the ID is malformed. Cloudflare signs IDs, so a made-up one is
// caught here and never starts an object.
function findGame(id: string) {
  try {
    return exports.RpsGame.get(exports.RpsGame.idFromString(id));
  } catch {
    return null;
  }
}
