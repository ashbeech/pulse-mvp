// Concept: look up an agent by the hash of its token. The token itself is never stored,
// so a leaked database does not leak working credentials.
import { and, eq, isNull } from 'drizzle-orm';
import { agentTokens, type Database } from '@pulse/database';

export async function findOrganisationByTokenHash(db: Database, tokenHash: string): Promise<string | null> {
  const [row] = await db
    .select({ organisationId: agentTokens.organisationId })
    .from(agentTokens)
    .where(and(eq(agentTokens.tokenHash, tokenHash), isNull(agentTokens.revokedAt)));
  return row?.organisationId ?? null;
}
