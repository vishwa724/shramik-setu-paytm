import { z } from 'zod';
import { StateCode } from '../workers/workers.dto';

export const OrgType = z.enum([
  'PRINCIPAL_EMPLOYER',
  'CONTRACTOR',
  'SUB_CONTRACTOR',
  'PARTNER',
]);

export const CreateOrganisationSchema = z
  .object({
    legalName: z.string().trim().min(2).max(200),
    displayName: z.string().trim().max(120).optional(),
    orgType: OrgType,
    /** Required for a contractor: the organisation it sits beneath. */
    parentId: z.string().uuid().optional(),
    cin: z.string().trim().max(30).optional(),
    pan: z.string().regex(/^[A-Z]{5}\d{4}[A-Z]$/).optional(),
    gstin: z
      .string()
      .regex(/^\d{2}[A-Z]{5}\d{4}[A-Z]\d[Z][A-Z\d]$/)
      .optional(),
    state: StateCode,
    /** Contractor licence under the OSH Code — required at 50+ workers. */
    licenceNumber: z.string().trim().max(60).optional(),
    licenceExpiry: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    contactName: z.string().trim().max(120).optional(),
    contactMobile: z.string().regex(/^[6-9]\d{9}$/).optional(),
    contactEmail: z.string().email().max(200).optional(),
  })
  .refine((v) => v.orgType === 'PRINCIPAL_EMPLOYER' || !!v.parentId, {
    message: 'A contractor must sit beneath a parent organisation',
    path: ['parentId'],
  })
  .refine((v) => v.orgType !== 'PRINCIPAL_EMPLOYER' || !v.parentId, {
    message: 'A principal employer sits at the top of a chain and has no parent',
    path: ['parentId'],
  });

export type CreateOrganisationDto = z.infer<typeof CreateOrganisationSchema>;

export const CreateProjectSchema = z.object({
  employerId: z.string().uuid(),
  name: z.string().trim().min(2).max(160),
  code: z.string().trim().max(40).optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

export type CreateProjectDto = z.infer<typeof CreateProjectSchema>;

/**
 * Geo-fence, as a GeoJSON-style ring of [longitude, latitude] pairs.
 *
 * Sites are not circles — a linear site like a highway package or a metro
 * viaduct is badly served by a radius, and a radius wide enough to cover it
 * would also cover half the neighbourhood.
 *
 * A closing point identical to the first is accepted and dropped, since most
 * GeoJSON producers emit one.
 */
export const GeofenceSchema = z
  .array(z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]))
  .min(3, 'A geo-fence needs at least three points')
  .max(200, 'A geo-fence of more than 200 points is almost certainly an error');

export const CreateSiteSchema = z.object({
  employerId: z.string().uuid(),
  projectId: z.string().uuid().optional(),
  name: z.string().trim().min(2).max(160),
  addressLine: z.string().trim().max(300).optional(),
  district: z.string().trim().min(2).max(80),
  state: StateCode,
  geofence: GeofenceSchema,
  /** Tolerance outside the polygon before OUTSIDE_GEOFENCE is flagged. */
  geofenceBufferM: z.number().int().min(0).max(2000).default(100),
  wageCycle: z.enum(['MONTHLY', 'FORTNIGHTLY', 'WEEKLY']).default('MONTHLY'),
  /** Day of month by which the preceding period's wages must be paid. */
  wageDueDay: z.number().int().min(1).max(28).default(7),
});

export type CreateSiteDto = z.infer<typeof CreateSiteSchema>;

export const CreateGangSchema = z.object({
  siteId: z.string().uuid(),
  contractorId: z.string().uuid(),
  name: z.string().trim().min(1).max(120),
  trade: z.string().trim().max(80).optional(),
  supervisorId: z.string().uuid().optional(),
});

export type CreateGangDto = z.infer<typeof CreateGangSchema>;

/**
 * Deployment — where the minimum-wage floor is enforced.
 *
 * A rate below the state-notified minimum for the trade and skill grade is
 * rejected by a database trigger, not by this schema. That is deliberate: the
 * guarantee must hold for every write path, including a future bulk import.
 */
export const CreateDeploymentSchema = z.object({
  workerId: z.string().uuid(),
  siteId: z.string().uuid(),
  contractorId: z.string().uuid(),
  gangId: z.string().uuid().optional(),
  trade: z.string().trim().min(2).max(80),
  scheduledEmployment: z.string().trim().max(80).default('CONSTRUCTION'),
  zone: z.string().trim().max(40).default('DEFAULT'),
  skillGrade: z.enum(['L0', 'L1', 'L2', 'L3']).default('L0'),
  wageBasis: z.enum(['DAILY', 'PIECE_RATE', 'MONTHLY']).default('DAILY'),
  ratePaise: z.number().int().positive(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  /** Statutory under the OSH Code, and the first thing asked for after an accident. */
  inductionCompleted: z.boolean().default(false),
});

export type CreateDeploymentDto = z.infer<typeof CreateDeploymentSchema>;

export const EndDeploymentSchema = z.object({
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reason: z.string().trim().max(200).optional(),
});

export type EndDeploymentDto = z.infer<typeof EndDeploymentSchema>;
