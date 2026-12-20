import { z } from 'zod';

export const AttendanceStatus = z.enum([
  'PRESENT', 'ABSENT', 'HALF_DAY', 'LEAVE', 'HOLIDAY',
]);

export const GeoSchema = z.object({
  lon: z.number().min(-180).max(180),
  lat: z.number().min(-90).max(90),
  accuracyM: z.number().min(0).max(10_000).optional(),
});

/**
 * A single attendance mark.
 *
 * `capturedAt` is the ON-DEVICE clock at the moment of marking, which may
 * precede the sync by days — sites lose network for long stretches. It is
 * deliberately distinct from the server's `synced_at`; the gap between them is
 * what raises the BACKDATED flag.
 *
 * `clientRef` lets the supervisor app reconcile per-item outcomes in a bulk
 * sync without relying on array position.
 */
export const AttendanceMarkSchema = z
  .object({
    clientRef: z.string().max(64).optional(),
    deploymentId: z.string().uuid(),
    workDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD'),
    status: AttendanceStatus,
    hoursWorked: z.number().min(0).max(24).default(0),
    overtimeHours: z.number().min(0).max(12).default(0),
    absenceReason: z.string().max(200).optional(),
    capturedAt: z.string().datetime({ offset: true }),
    deviceId: z.string().min(1).max(128),
    geo: GeoSchema.optional(),
    livenessRef: z.string().max(500).optional(),
    livenessScore: z.number().min(0).max(1).optional(),
  })
  .refine((v) => v.status !== 'PRESENT' || v.hoursWorked > 0, {
    message: 'A PRESENT day must record hours worked',
    path: ['hoursWorked'],
  })
  .refine(
    (v) => v.status !== 'ABSENT' || (v.hoursWorked === 0 && v.overtimeHours === 0),
    { message: 'An ABSENT day must not record hours', path: ['hoursWorked'] },
  );

export type AttendanceMarkDto = z.infer<typeof AttendanceMarkSchema>;

/**
 * Offline batch sync — the primary write path for the supervisor app.
 *
 * Capped at 500 events: a supervisor marking a 60-worker gang offline for a
 * week produces ~420 events, so this covers the realistic worst case while
 * bounding request size on a poor connection.
 */
export const BulkSyncSchema = z.object({
  deviceId: z.string().min(1).max(128),
  events: z.array(AttendanceMarkSchema).min(1).max(500),
});

export type BulkSyncDto = z.infer<typeof BulkSyncSchema>;

export const WorkerConfirmationSchema = z.object({
  confirmed: z.boolean(),
  channel: z.enum(['IVR', 'WHATSAPP', 'WORKER_APP']),
  remarkAudioRef: z.string().max(500).optional(),
});

export type WorkerConfirmationDto = z.infer<typeof WorkerConfirmationSchema>;
