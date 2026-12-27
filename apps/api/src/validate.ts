// Concept: validate once, at the boundary. After this call the data is typed and trusted.
// The message names the first bad field, but never repeats the value.
import type { z } from 'zod';
import { AppError } from './errors.ts';

export function parseRequest<T extends z.ZodType>(schema: T, input: unknown): z.output<T> {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  const path = result.error.issues[0]?.path.join('.');
  throw new AppError('invalid_request', path ? `Invalid value at ${path}` : 'Invalid request');
}
