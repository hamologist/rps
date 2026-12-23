import { createScheduledController } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import worker from '../server/index.ts';
import { PLAYER_TTL, TOUCH_INTERVAL } from '../server/players.ts';
import { agePlayer, BASE, gameCredentials, newGame, newPlayer, playerCredentials, post, request } from './helpers.ts';

async function expectError(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(await response.json()).toMatchObject({ error: { code } });
}

describe('POST /api/players', () => {
  it('creates a player', async () => {
    const response = await post('/api/players', { username: '  alice ' });
    expect(response.status).toBe(201);
    const player = await response.json<any>();
    expect(player).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      discriminator: expect.any(Number),
      display_name: `alice#${String(player.discriminator).padStart(4, '0')}`,
      secret: expect.stringMatching(/^[\w-]{43}$/),
    });
    const row = await env.DB.prepare('SELECT * FROM players WHERE id = ?').bind(player.id).first();
    expect(JSON.stringify(row)).not.toContain(player.secret);
  });

  it.each(['', '   ', 'a b', 'é', 'x'.repeat(33), 'a#1'])('rejects the username "%s"', async (username) => {
    await expectError(await post('/api/players', { username }), 400, 'invalid_username');
  });

  it.each([
    ['broken JSON', '{'],
    ['the wrong type', '{"username": 5}'],
    ['a large body', JSON.stringify({ username: 'a', padding: 'x'.repeat(4096) })],
  ])('rejects %s', async (_, body) => {
    await expectError(await post('/api/players', body), 400, 'bad_request');
  });

  it('finds the last free number for a name, then reports that there are none', async () => {
    await env.DB
      .prepare(
        `WITH RECURSIVE numbers(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM numbers WHERE n < 9999)
         INSERT INTO players SELECT 'popular' || n, 'popular', n, '', ? FROM numbers WHERE n != 1234`,
      )
      .bind(Date.now())
      .run();
    expect(await newPlayer('popular')).toMatchObject({ display_name: 'popular#1234' });
    await expectError(await post('/api/players', { username: 'popular' }), 409, 'username_exhausted');
  });
});

describe('POST /api/players/verify', () => {
  it('checks credentials, which counts as activity', async () => {
    const alice = await newPlayer('alice');
    await agePlayer(alice, PLAYER_TTL * 2);
    const response = await post('/api/players/verify', playerCredentials(alice));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: alice.id, display_name: alice.display_name });
    await worker.scheduled(createScheduledController(), env);
    expect((await post('/api/players/verify', playerCredentials(alice))).status).toBe(200);
  });

  it('rejects bad credentials', async () => {
    const { id } = await newPlayer('alice');
    for (const body of [{ player_id: id, player_secret: 'wrong' }, { player_id: 'nobody', player_secret: '' }, {}]) {
      await expectError(await post('/api/players/verify', body), 401, 'invalid_credentials');
    }
  });
});

describe('games', () => {
  it('needs a valid player', async () => {
    await expectError(await post('/api/games', { player_id: 'x', player_secret: 'y' }), 401, 'invalid_credentials');
  });

  it('shows who is inviting', async () => {
    const alice = await newPlayer('alice');
    const game = await newGame(alice);
    const response = await post('/api/games/verify', gameCredentials(game));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      id: game.id,
      status: 'WAITING_FOR_GUEST_TO_JOIN',
      host_display_name: alice.display_name,
    });
  });

  it('rejects bad credentials', async () => {
    const game = await newGame(await newPlayer('alice'));
    const unused = exports.RpsGame.newUniqueId().toString();
    for (const id of [game.id, unused, 'nonsense', '', '0'.repeat(64)]) {
      const response = await post('/api/games/verify', { game_id: id, game_secret: 'wrong' });
      await expectError(response, 401, 'invalid_game_credentials');
    }
  });
});

it('deletes only expired players', async () => {
  const [stale, recent] = [await newPlayer('stale'), await newPlayer('recent')];
  await agePlayer(stale, PLAYER_TTL + TOUCH_INTERVAL + 1000);
  await agePlayer(recent, PLAYER_TTL);
  await worker.scheduled(createScheduledController(), env);
  expect((await post('/api/players/verify', playerCredentials(stale))).status).toBe(401);
  expect((await post('/api/players/verify', playerCredentials(recent))).status).toBe(200);
});

describe('requests in general', () => {
  it('reports health', async () => {
    const response = await request('/api/healthz');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok' });
  });

  it('rejects unknown paths and methods', async () => {
    expect((await request('/nope')).status).toBe(404);
    expect((await request('/constructor')).status).toBe(404);
    expect((await request('/players')).status).toBe(404);
    expect((await request('/api/players')).status).toBe(405);
    expect((await post('/api/healthz', {})).status).toBe(405);
    expect((await request('/ws/abc')).status).toBe(426);
  });

  it("doesn't let other websites read responses", async () => {
    const response = await post('/api/players', { username: 'a' }, { Origin: 'https://evil.example' });
    expect(response.headers.has('Access-Control-Allow-Origin')).toBe(false);
  });

  it('limits each visitor', async () => {
    const statuses = [];
    for (let i = 0; i < 60; i++) {
      statuses.push((await request('/api/healthz', { headers: { 'CF-Connecting-IP': '192.0.2.1' } })).status);
    }
    expect(statuses[0]).toBe(200);
    expect(statuses.at(-1)).toBe(429);
    expect((await request('/api/healthz', { headers: { 'CF-Connecting-IP': '192.0.2.2' } })).status).toBe(200);
  });
});
