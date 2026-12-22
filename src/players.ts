// Players live in D1, because they exist before they join a game and can play
// in several.
import { hashSecret } from './secrets.ts';

const HOUR = 60 * 60 * 1000;
export const PLAYER_TTL = 24 * HOUR;

// A game saves its players' activity at most this often, to spare D1 a write on
// every move.
export const TOUCH_INTERVAL = HOUR / 4;

const RANDOM_ATTEMPTS = 3;

export interface Player {
  id: string;
  discriminator: number;
  displayName: string;
}

interface PlayerRow {
  id: string;
  base_name: string;
  discriminator: number;
}

function toPlayer({ id, base_name, discriminator }: PlayerRow): Player {
  return { id, discriminator, displayName: `${base_name}#${String(discriminator).padStart(4, '0')}` };
}

// Returns null if every discriminator for the name is taken.
export async function createPlayer(db: D1Database, name: string, secretHash: string): Promise<Player | null> {
  const id = crypto.randomUUID();
  const now = Date.now();
  for (let attempt = 0; attempt < RANDOM_ATTEMPTS; attempt++) {
    const row = await db
      .prepare(
        `INSERT INTO players (id, base_name, discriminator, secret_hash, last_active_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (base_name, discriminator) DO NOTHING
         RETURNING id, base_name, discriminator`,
      )
      .bind(id, name, Math.floor(Math.random() * 10_000), secretHash, now)
      .first<PlayerRow>();
    if (row) {
      return toPlayer(row);
    }
  }
  // The name is popular, so pick from the numbers that are left.
  const row = await db
    .prepare(
      `WITH RECURSIVE numbers(n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM numbers WHERE n < 9999)
       INSERT INTO players (id, base_name, discriminator, secret_hash, last_active_at)
       SELECT ?1, ?2, n, ?3, ?4 FROM numbers
       WHERE n NOT IN (SELECT discriminator FROM players WHERE base_name = ?2)
       ORDER BY random() LIMIT 1
       RETURNING id, base_name, discriminator`,
    )
    .bind(id, name, secretHash, now)
    .first<PlayerRow>();
  return row && toPlayer(row);
}

// Checks a player's secret, which counts as activity. Returns null if it is
// wrong or the player doesn't exist.
export async function authenticatePlayer(db: D1Database, id: string, secret: string): Promise<Player | null> {
  const row = await db
    .prepare(
      `UPDATE players SET last_active_at = ? WHERE id = ? AND secret_hash = ?
       RETURNING id, base_name, discriminator`,
    )
    .bind(Date.now(), id, hashSecret(secret))
    .first<PlayerRow>();
  return row && toPlayer(row);
}

// Records activity. Returns false if the player has expired.
export async function touchPlayer(db: D1Database, id: string): Promise<boolean> {
  const { meta } = await db.prepare('UPDATE players SET last_active_at = ? WHERE id = ?').bind(Date.now(), id).run();
  return meta.changes > 0;
}

export async function deleteExpiredPlayers(db: D1Database): Promise<number> {
  // Recorded activity can be out of date by up to TOUCH_INTERVAL.
  const cutoff = Date.now() - PLAYER_TTL - TOUCH_INTERVAL;
  const { meta } = await db.prepare('DELETE FROM players WHERE last_active_at < ?').bind(cutoff).run();
  return meta.changes;
}
