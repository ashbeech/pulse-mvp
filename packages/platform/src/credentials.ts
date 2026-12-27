// Concept: store credentials as hashes. Passwords get a slow salted hash because people pick weak ones.
// Agent tokens are long and random, so one fast SHA-256 is enough and keeps ingest cheap.
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

const KEY_LENGTH = 32;

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, KEY_LENGTH, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, key) =>
      error ? reject(error) : resolve(key),
    );
  });
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  return `scrypt:${salt.toString('base64')}:${(await derive(password, salt)).toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, salt, expected] = stored.split(':');
  if (scheme !== 'scrypt' || !salt || !expected) return false;
  const expectedKey = Buffer.from(expected, 'base64');
  const actualKey = await derive(password, Buffer.from(salt, 'base64'));
  return expectedKey.length === actualKey.length && timingSafeEqual(expectedKey, actualKey);
}

export function hashAgentToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
