// Concept: allow by exact match. A container qualifies only if Compose labelled it with this project
// and with one of three services. Postgres, Nginx, the Lab and other projects can never match.
import { ControllableServiceSchema, type ControllableService } from '@pulse/contracts';

export const PROJECT_LABEL = 'com.docker.compose.project';
export const SERVICE_LABEL = 'com.docker.compose.service';

export function controllableService(labels: Record<string, string>, project: string): ControllableService | null {
  if (labels[PROJECT_LABEL] !== project) return null;
  return ControllableServiceSchema.safeParse(labels[SERVICE_LABEL]).data ?? null;
}
