// Concept: shared contracts. The API and the browser import the same request and response schemas.
// A change to a response shape becomes a type error on both sides.
import { z } from 'zod';
import { AlertSchema, StreamCursorSchema } from './events.ts';
import { TelemetrySampleSchema } from './telemetry.ts';

export const RoleSchema = z.enum(['admin', 'viewer']);
export type Role = z.infer<typeof RoleSchema>;

export const LoginRequestSchema = z.strictObject({
  email: z.email().max(200),
  password: z.string().min(1).max(200),
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

const OrganisationSchema = z.strictObject({ id: z.uuid(), name: z.string() });

export const SwitchOrganisationSchema = z.strictObject({ organisationId: z.uuid() });

export const CurrentUserSchema = z.strictObject({
  id: z.uuid(),
  email: z.email(),
  role: RoleSchema,
  /** Operators may use the Engineering Lab, which acts on infrastructure shared by every tenant. */
  isOperator: z.boolean(),
  /** The organisation this session is working in. */
  organisation: OrganisationSchema,
  /** Every organisation the user belongs to. */
  organisations: z.array(OrganisationSchema),
});
export type CurrentUser = z.infer<typeof CurrentUserSchema>;

/** Sent once by a new agent, with an enrolment token. */
export const EnrolRequestSchema = z.strictObject({
  hostname: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9.-]{0,62}$/),
  kind: z.enum(['workstation', 'vdi']),
  os: z.string().min(1).max(80),
  location: z.string().min(1).max(80),
  cpuCores: z.int().min(1).max(1_024),
  memoryGb: z.int().min(1).max(65_536),
});
export type EnrolRequest = z.infer<typeof EnrolRequestSchema>;

/** The token is shown only here. The server keeps a hash. */
export const EnrolResponseSchema = z.strictObject({ machineId: z.uuid(), token: z.string() });
export type EnrolResponse = z.infer<typeof EnrolResponseSchema>;

export const ConnectionStatusSchema = z.enum(['online', 'offline']);
export type ConnectionStatus = z.infer<typeof ConnectionStatusSchema>;

export const MachineSchema = z.strictObject({
  id: z.uuid(),
  hostname: z.string(),
  kind: z.enum(['workstation', 'vdi']),
  os: z.string(),
  location: z.string(),
  cpuCores: z.int().positive(),
  memoryGb: z.int().positive(),
});
export type Machine = z.infer<typeof MachineSchema>;

export const MachineStateSchema = z.strictObject({
  machine: MachineSchema,
  status: ConnectionStatusSchema,
  /** Null until the machine reports for the first time. */
  latest: TelemetrySampleSchema.nullable(),
});
export type MachineState = z.infer<typeof MachineStateSchema>;

export const FleetSnapshotSchema = z.strictObject({
  /** Read before the machine rows, so replaying from it can repeat events but never miss one. Null while Redis is down. */
  cursor: StreamCursorSchema.nullable(),
  generatedAt: z.iso.datetime(),
  machines: z.array(MachineStateSchema),
  openAlerts: z.array(AlertSchema),
});
export type FleetSnapshot = z.infer<typeof FleetSnapshotSchema>;

/** The shortest range reads raw samples. The others read one-minute rollups. */
export const HistoryRangeSchema = z.enum(['15m', '1h', '2h', '24h']);
export type HistoryRange = z.infer<typeof HistoryRangeSchema>;

export const HistoryPointSchema = z.strictObject({
  at: z.iso.datetime(),
  cpuAvg: z.number(),
  /** Kept beside the average so a short spike stays visible after bucketing. */
  cpuMax: z.number(),
  memoryAvg: z.number(),
  memoryMax: z.number(),
  latencyAvg: z.number(),
  samples: z.int().positive(),
});
export type HistoryPoint = z.infer<typeof HistoryPointSchema>;

export const MachineHistorySchema = z.strictObject({
  machineId: z.uuid(),
  range: HistoryRangeSchema,
  bucketSeconds: z.int().positive(),
  points: z.array(HistoryPointSchema),
});
export type MachineHistory = z.infer<typeof MachineHistorySchema>;

/** The same buckets across every machine in the organisation. */
export const FleetHistorySchema = z.strictObject({
  range: HistoryRangeSchema,
  bucketSeconds: z.int().positive(),
  points: z.array(HistoryPointSchema),
});
export type FleetHistory = z.infer<typeof FleetHistorySchema>;

export const AlertQuerySchema = z.strictObject({
  status: z.enum(['open', 'resolved', 'all']).default('all'),
  machineId: z.uuid().optional(),
  /** `nextBefore` from the previous page. */
  before: z.iso.datetime().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type AlertQuery = z.input<typeof AlertQuerySchema>;

export const AlertListItemSchema = AlertSchema.extend({ hostname: z.string() });
export type AlertListItem = z.infer<typeof AlertListItemSchema>;

export const AlertPageSchema = z.strictObject({
  alerts: z.array(AlertListItemSchema),
  nextBefore: z.iso.datetime().nullable(),
});
export type AlertPage = z.infer<typeof AlertPageSchema>;

export const ApiErrorSchema = z.strictObject({
  error: z.enum(['invalid_request', 'unauthenticated', 'forbidden', 'not_found', 'conflict', 'rate_limited', 'overloaded', 'internal']),
  message: z.string(),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;
