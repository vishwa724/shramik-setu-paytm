import { z } from 'zod';

export const GRIEVANCE_CATEGORIES = [
  'WAGE_NOT_PAID',
  'WAGE_UNDERPAID',
  'UNEXPLAINED_DEDUCTION',
  'ATTENDANCE_WRONG',
  'UNSAFE_CONDITIONS',
  'HARASSMENT',
  'DOCUMENT_WITHHELD',
  'OTHER',
] as const;

export const GRIEVANCE_STATUSES = [
  'OPEN',
  'ACKNOWLEDGED',
  'IN_PROGRESS',
  'RESOLVED',
  'REJECTED',
  'WITHDRAWN',
] as const;

/**
 * Raising a grievance.
 *
 * `workerId` is optional and is ignored unless the caller is raising one on
 * somebody's behalf — a field agent or a call-centre operator. A worker's own
 * id comes from the token, so a worker cannot file under another name.
 */
export const RaiseGrievanceSchema = z
  .object({
    workerId: z.string().uuid().optional(),
    deploymentId: z.string().uuid().optional(),
    siteId: z.string().uuid().optional(),
    category: z.enum(GRIEVANCE_CATEGORIES),
    // Either words or a recording. A worker who cannot write must not be
    // reduced to a category code with nothing behind it.
    description: z.string().trim().min(1).max(4000).optional(),
    audioRef: z.string().max(500).optional(),
    language: z.string().max(10).default('hi-IN'),
    channel: z.enum(['WORKER_APP', 'IVR', 'WHATSAPP', 'FIELD_AGENT', 'CALL_CENTRE'])
      .default('WORKER_APP'),
  })
  .refine((v) => Boolean(v.description?.trim()) || Boolean(v.audioRef), {
    message: 'A grievance needs either a description or a recording',
    path: ['description'],
  });

export type RaiseGrievanceDto = z.infer<typeof RaiseGrievanceSchema>;

/**
 * Moving a grievance along.
 *
 * A note is required for every terminal status. "Resolved" with no words is
 * how a backlog gets cleared without anything being fixed, and it is the exact
 * failure this feature exists to make visible.
 */
export const UpdateGrievanceSchema = z
  .object({
    status: z.enum(GRIEVANCE_STATUSES),
    note: z.string().trim().max(4000).optional(),
    audioRef: z.string().max(500).optional(),
    assignedTo: z.string().uuid().optional(),
  })
  .refine(
    (v) =>
      !['RESOLVED', 'REJECTED'].includes(v.status) ||
      Boolean(v.note?.trim()) ||
      Boolean(v.audioRef),
    {
      message: 'Closing a grievance requires a reason the worker can be told',
      path: ['note'],
    },
  );

export type UpdateGrievanceDto = z.infer<typeof UpdateGrievanceSchema>;
