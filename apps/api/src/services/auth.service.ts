// Concept: login answers the same way for a wrong password and an unknown email,
// and takes the same time, so it does not reveal which accounts exist.
import type { CurrentUser, LoginRequest } from '@pulse/contracts';
import type { Database } from '@pulse/database';
import { hashPassword, verifyPassword } from '@pulse/platform';
import { AppError } from '../errors.ts';
import { findUser, type StoredUser } from '../repositories/user.repo.ts';

const MAX_ATTEMPTS = 10;
const WINDOW_MS = 60_000;

export function createAuthService(db: Database) {
  const decoyHash = hashPassword('no user has this password');
  // Per replica. Production would count attempts in shared storage.
  const attempts = new Map<string, { count: number; resetAt: number }>();

  const limitAttempts = (key: string) => {
    const now = Date.now();
    if (attempts.size > 10_000) attempts.clear();
    const current = attempts.get(key);
    const entry = current && current.resetAt > now ? current : { count: 0, resetAt: now + WINDOW_MS };
    entry.count += 1;
    attempts.set(key, entry);
    if (entry.count > MAX_ATTEMPTS) {
      throw new AppError('rate_limited', 'Too many attempts. Try again in a minute.', Math.ceil((entry.resetAt - now) / 1_000));
    }
  };

  return {
    async login({ email, password }: LoginRequest): Promise<CurrentUser> {
      const key = email.toLowerCase();
      limitAttempts(key);
      const user = await findUser(db, { email: key });
      const matches = await verifyPassword(password, user?.passwordHash ?? (await decoyHash));
      if (!user || !matches) throw new AppError('unauthenticated', 'Email or password is incorrect');
      attempts.delete(key);
      return inOrganisation(user, user.memberships[0]?.organisation.id);
    },
    async currentUser(userId: string, organisationId: string): Promise<CurrentUser> {
      const user = await findUser(db, { id: userId });
      if (!user) throw new AppError('unauthenticated', 'Sign in first');
      return inOrganisation(user, organisationId);
    },
  };
}
export type AuthService = ReturnType<typeof createAuthService>;

/** The one place that turns a membership into access. No membership gives the same answer as no organisation. */
function inOrganisation(user: StoredUser, organisationId: string | undefined): CurrentUser {
  const membership = user.memberships.find((item) => item.organisation.id === organisationId);
  if (!membership) throw new AppError('not_found', 'Organisation not found');
  return {
    id: user.id,
    email: user.email,
    isOperator: user.isOperator,
    role: membership.role,
    organisation: membership.organisation,
    organisations: user.memberships.map((item) => item.organisation),
  };
}
