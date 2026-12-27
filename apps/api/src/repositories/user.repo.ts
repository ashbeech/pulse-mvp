// Concept: a repository returns plain data and knows nothing about HTTP or cookies.
// The organisation is joined here so the service needs only one query.
import { eq } from 'drizzle-orm';
import { organisations, users, type Database } from '@pulse/database';

const columns = {
  id: users.id,
  email: users.email,
  passwordHash: users.passwordHash,
  role: users.role,
  isOperator: users.isOperator,
  organisation: { id: organisations.id, name: organisations.name },
};

export async function findUser(db: Database, by: { email: string } | { id: string }) {
  const [user] = await db
    .select(columns)
    .from(users)
    .innerJoin(organisations, eq(users.organisationId, organisations.id))
    .where('email' in by ? eq(users.email, by.email) : eq(users.id, by.id));
  return user ?? null;
}
