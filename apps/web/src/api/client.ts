// Concept: validate at the boundary, on the browser side too. Every response goes through its shared schema,
// so a server that returns the wrong shape fails here and not deep inside a component.
import type { z } from 'zod';
import { ApiErrorSchema, type ApiError } from '@pulse/contracts';

export class RequestError extends Error {
  readonly status: number;
  readonly code: ApiError['error'] | 'network';
  constructor(status: number, code: RequestError['code'], message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function request<T extends z.ZodType>(schema: T, path: string, init: { method?: string; body?: unknown } = {}): Promise<z.output<T>> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: init.method ?? 'GET',
      credentials: 'same-origin',
      signal: AbortSignal.timeout(15_000),
      ...(init.body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(init.body) }),
    });
  } catch {
    throw new RequestError(0, 'network', 'The server cannot be reached');
  }
  const body: unknown = await response.json().catch(() => null);
  if (response.ok) return schema.parse(body);
  const error = ApiErrorSchema.safeParse(body);
  throw new RequestError(response.status, error.data?.error ?? 'internal', error.data?.message ?? `Request failed (${response.status})`);
}

export const isUnauthenticated = (error: unknown) => error instanceof RequestError && error.status === 401;
