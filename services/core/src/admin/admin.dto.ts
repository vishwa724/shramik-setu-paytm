import { z } from 'zod';

/**
 * Roles whose visibility is not confined to one tenant.
 *
 * ScopeService.visibleOrganisations returns 'ALL' for each of these, so
 * granting one hands the holder every employer, site, worker and wage ledger
 * in the system. Only a platform administrator may assign them; AdminService
 * enforces that on both create and update.
 *
 * OMBUDSMAN is on this list because the ombudsman must reach across employers
 * to investigate a grievance independently. That is the role working as
 * intended — and exactly why a tenant administrator must not be able to grant
 * it.
 */
export const CROSS_TENANT_ROLES = ['PLATFORM_ADMIN', 'OMBUDSMAN'] as const;

/**
 * Roles an administrator may assign.
 *
 * Deliberately narrower than the database CHECK constraint, which also permits
 * PLATFORM_ADMIN. Platform administration is not grantable through the API —
 * it is the role that can reach every tenant, and the blast radius of an
 * accidental grant is the whole system. It is set by a DBA, on purpose, with
 * someone watching.
 *
 * OMBUDSMAN stays in this list so that a platform administrator can still
 * provision one, but it carries the same blast radius: see CROSS_TENANT_ROLES
 * above and the guard in AdminService.
 */
export const AssignableRole = z.enum([
  'WORKER',
  'SUPERVISOR',
  'CONTRACTOR_ADMIN',
  'EMPLOYER_ADMIN',
  'COMPLIANCE_MANAGER',
  'FIELD_AGENT',
  'OMBUDSMAN',
]);

export type AssignableRoleName = z.infer<typeof AssignableRole>;

export const LanguageCode = z.enum([
  'hi-IN',
  'en-IN',
  'bho-IN',
  'mai-IN',
  'bn-IN',
  'or-IN',
]);

export const CreateUserSchema = z
  .object({
    mobile: z.string().regex(/^[6-9]\d{9}$/, 'Must be a ten-digit Indian mobile number'),
    fullName: z.string().trim().min(2).max(120),
    role: AssignableRole,
    /**
     * The organisation this user acts for. Required for every role except
     * WORKER and OMBUDSMAN — a supervisor or contractor admin with no
     * organisation would be scoped to nothing and see an empty app, which
     * reads as a broken product rather than a misconfiguration.
     */
    organisationId: z.string().uuid().optional(),
    /** Links a login to an existing worker record. */
    workerId: z.string().uuid().optional(),
    language: LanguageCode.default('hi-IN'),
  })
  .strict()
  .superRefine((v, ctx) => {
    const needsOrg = !['WORKER', 'OMBUDSMAN'].includes(v.role);
    if (needsOrg && !v.organisationId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['organisationId'],
        message: `A ${v.role} must belong to an organisation`,
      });
    }
    // A worker login exists to show someone their own record. Without the
    // link there is nothing for them to look at.
    if (v.role === 'WORKER' && !v.workerId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['workerId'],
        message: 'A WORKER login must be linked to a worker record',
      });
    }
  });

export const UpdateUserSchema = z
  .object({
    fullName: z.string().trim().min(2).max(120).optional(),
    role: AssignableRole.optional(),
    organisationId: z.string().uuid().nullable().optional(),
    language: LanguageCode.optional(),
    isActive: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'Nothing to change');

export const ListUsersSchema = z
  .object({
    organisationId: z.string().uuid().optional(),
    role: AssignableRole.optional(),
    q: z.string().trim().max(120).optional(),
    includeInactive: z.coerce.boolean().default(false),
    limit: z.coerce.number().int().min(1).max(200).default(50),
    offset: z.coerce.number().int().min(0).default(0),
  })
  .strict();

export type CreateUserDto = z.infer<typeof CreateUserSchema>;
export type UpdateUserDto = z.infer<typeof UpdateUserSchema>;
export type ListUsersDto = z.infer<typeof ListUsersSchema>;
