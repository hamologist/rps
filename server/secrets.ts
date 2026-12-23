import { createHash, randomBytes } from 'node:crypto';

// A new secret, to hand to the client once. Only its hash is stored.
export function newSecret(): { secret: string; hash: string } {
  const secret = randomBytes(32).toString('base64url');
  return { secret, hash: hashSecret(secret) };
}

export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}
