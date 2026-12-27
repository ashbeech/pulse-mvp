// Concept: structured logging. Every line is JSON with a service name.
// Credentials are redacted here, so no caller has to remember to do it.
import { pino, type DestinationStream, type Logger } from 'pino';

const secretFields = ['password', 'passwordHash', 'token', 'authorization', 'cookie', 'SESSION_SECRET'];

export type { Logger } from 'pino';

export function createLogger(service: string, destination?: DestinationStream): Logger {
  const options = {
    name: service,
    level: process.env['LOG_LEVEL'] ?? 'info',
    redact: {
      paths: [...secretFields.flatMap((field) => [field, `*.${field}`]), 'req.headers.authorization', 'req.headers.cookie'],
      censor: '[redacted]',
    },
  };
  return destination ? pino(options, destination) : pino(options);
}
