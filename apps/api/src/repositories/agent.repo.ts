// Concept: look up an agent by the hash of its token. The token itself is never stored,
// so a leaked database does not leak working credentials.
import { and, eq, isNull } from 'drizzle-orm';
import type { EnrolRequest } from '@pulse/contracts';
import { agentTokens, machines, type Database, type Transaction } from '@pulse/database';

export type AgentIdentity = { organisationId: string; kind: 'fleet' | 'machine' | 'enrolment'; machineId: string | null };

export async function findAgentByTokenHash(db: Database, tokenHash: string): Promise<AgentIdentity | null> {
  const [row] = await db
    .select({ organisationId: agentTokens.organisationId, kind: agentTokens.kind, machineId: agentTokens.machineId })
    .from(agentTokens)
    .where(and(eq(agentTokens.tokenHash, tokenHash), isNull(agentTokens.revokedAt)));
  return row ?? null;
}

/** Registers a machine, or updates the one that already has this hostname. */
export async function upsertMachine(tx: Transaction, organisationId: string, id: string, details: EnrolRequest): Promise<string> {
  const { hostname: _key, ...changes } = details;
  const [row] = await tx
    .insert(machines)
    .values({ id, organisationId, ...details })
    .onConflictDoUpdate({ target: [machines.organisationId, machines.hostname], set: changes })
    .returning({ id: machines.id });
  return row!.id;
}

/** Issues a machine token and revokes the ones before it, so a machine has one working credential. */
export async function replaceMachineToken(tx: Transaction, token: { id: string; organisationId: string; machineId: string; tokenHash: string }): Promise<void> {
  await tx.update(agentTokens).set({ revokedAt: new Date() }).where(and(eq(agentTokens.machineId, token.machineId), isNull(agentTokens.revokedAt)));
  await tx.insert(agentTokens).values({ ...token, kind: 'machine', label: 'Enrolled agent' });
}
