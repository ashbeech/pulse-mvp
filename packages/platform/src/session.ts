// Concept: stateless sessions. The cookie holds the encrypted identity, so any replica can read it
// and login survives a Redis outage. The trade-off is that a session cannot be revoked before it expires.
import { createHash } from 'node:crypto';
import { EncryptJWT, jwtDecrypt } from 'jose';
import { z } from 'zod';

export const SESSION_COOKIE = 'pulse_session';
export const SESSION_LIFETIME_SECONDS = 8 * 60 * 60;
const AUDIENCE = 'pulse';

const SessionSchema = z.object({
  userId: z.uuid(),
  organisationId: z.uuid(),
  role: z.enum(['admin', 'viewer']),
  isOperator: z.boolean(),
});
export type SessionIdentity = z.infer<typeof SessionSchema>;
/** `expiresAt` lets the SSE gateway close a stream when its session ends. */
export type Session = SessionIdentity & { expiresAt: Date };

export function createSessionCodec(secret: string) {
  const key = createHash('sha256').update(secret).digest();

  return {
    seal(identity: SessionIdentity, now = new Date()): Promise<string> {
      const issuedAt = Math.floor(now.getTime() / 1_000);
      return new EncryptJWT({ ...identity })
        .setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
        .setAudience(AUDIENCE)
        .setIssuedAt(issuedAt)
        .setExpirationTime(issuedAt + SESSION_LIFETIME_SECONDS)
        .encrypt(key);
    },

    /** Returns null for a missing, expired, altered or foreign cookie. The caller answers 401 for all of them. */
    async open(cookie: string | undefined, now = new Date()): Promise<Session | null> {
      if (!cookie) return null;
      try {
        const { payload } = await jwtDecrypt(cookie, key, {
          audience: AUDIENCE,
          currentDate: now,
          requiredClaims: ['exp'],
          keyManagementAlgorithms: ['dir'],
          contentEncryptionAlgorithms: ['A256GCM'],
        });
        return { ...SessionSchema.parse(payload), expiresAt: new Date(Number(payload.exp) * 1_000) };
      } catch {
        return null;
      }
    },
  };
}
export type SessionCodec = ReturnType<typeof createSessionCodec>;
