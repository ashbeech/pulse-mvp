// Concept: a repository returns plain data and knows nothing about HTTP or cookies.
// Memberships come back with the user, so the service can choose one without a second query.
import { eq } from 'drizzle-orm';
import type { Role } from '@pulse/contracts';
import { memberships, organisations, users, type Database } from '@pulse/database';

export type Membership = { organisation: { id: string; name: string }; role: Role };
export type StoredUser = { id: string; email: string; passwordHash: string; isOperator: boolean; memberships: Membership[] };

export async function findUser(db: Database, by: { email: string } | { id: string }): Promise<StoredUser | null> {
  const rows = await db
    .select({ user: users, role: memberships.role, organisation: { id: organisations.id, name: organisations.name } })
    .from(users)
    .innerJoin(memberships, eq(memberships.userId, users.id))
    .innerJoin(organisations, eq(organisations.id, memberships.organisationId))
    .where('email' in by ? eq(users.email, by.email) : eq(users.id, by.id))
    .orderBy(organisations.name);
  const user = rows[0]?.user;
  return user ? { ...user, memberships: rows.map(({ role, organisation }) => ({ role, organisation })) } : null;
}
