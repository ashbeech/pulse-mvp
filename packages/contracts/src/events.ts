// Concept: event contract design. A discriminated union inside a versioned envelope.
// Every event carries its tenant, an id for dedupe and a sequence for ordering within one machine.
import { z } from 'zod';
import { TelemetrySampleSchema } from './telemetry.ts';

export const EVENT_SCHEMA_VERSION = 1;

export const AlertRuleSchema = z.enum(['cpu_high', 'memory_high']);
export type AlertRule = z.infer<typeof AlertRuleSchema>;

export const AlertSeveritySchema = z.enum(['warning', 'critical']);
export type AlertSeverity = z.infer<typeof AlertSeveritySchema>;

export const AlertSchema = z.strictObject({
  id: z.uuid(),
  machineId: z.uuid(),
  rule: AlertRuleSchema,
  severity: AlertSeveritySchema,
  /** The reading that opened the alert. */
  value: z.number(),
  openedAt: z.iso.datetime(),
  resolvedAt: z.iso.datetime().nullable(),
});
export type Alert = z.infer<typeof AlertSchema>;

const envelope = {
  eventId: z.uuid(),
  schemaVersion: z.literal(EVENT_SCHEMA_VERSION),
  organisationId: z.uuid(),
  machineId: z.uuid(),
  /** Telemetry: the sample's sequence. Other events: the machine's last sequence when the event happened. */
  sequence: z.int().nonnegative(),
  occurredAt: z.iso.datetime(),
  /** Continues a trace across the outbox and the stream. Present only on the few batches that are traced. */
  traceparent: z.string().regex(/^[0-9a-f]{2}-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/).optional(),
};

export const PulseEventSchema = z.discriminatedUnion('type', [
  z.strictObject({ ...envelope, type: z.literal('telemetry.received'), payload: TelemetrySampleSchema }),
  z.strictObject({
    ...envelope,
    type: z.literal('machine.offline'),
    payload: z.strictObject({ lastSeenAt: z.iso.datetime() }),
  }),
  z.strictObject({ ...envelope, type: z.literal('alert.opened'), payload: AlertSchema }),
  z.strictObject({ ...envelope, type: z.literal('alert.resolved'), payload: AlertSchema }),
]);
export type PulseEvent = z.infer<typeof PulseEventSchema>;
export type PulseEventType = PulseEvent['type'];

/** A Redis Stream entry id, used as the replay cursor. */
export const StreamCursorSchema = z.string().regex(/^\d{1,16}-\d{1,16}$/);

/** What the gateway writes to a browser. One `events` message is sent per flush, in stream order. */
export const StreamMessageSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('events'), events: z.array(PulseEventSchema) }),
  z.strictObject({ kind: z.literal('status'), status: z.enum(['live', 'degraded']) }),
  z.strictObject({ kind: z.literal('resync'), reason: z.enum(['cursor_expired', 'slow_client']) }),
]);
export type StreamMessage = z.infer<typeof StreamMessageSchema>;
