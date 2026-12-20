import { z } from 'zod';

export const RegisterTypeSchema = z.enum([
  'MUSTER_ROLL',
  'WAGE_REGISTER',
  'DEDUCTION_REGISTER',
  'OVERTIME_REGISTER',
  'REGISTER_OF_WORKERS',
  'ADVANCES_REGISTER',
]);

export type RegisterType = z.infer<typeof RegisterTypeSchema>;

export const GenerateRegisterQuerySchema = z.object({
  siteId: z.string().uuid(),
  type: RegisterTypeSchema,
  period: z.string().regex(/^\d{4}-\d{2}$/, 'Period must be YYYY-MM'),
  format: z.enum(['json', 'csv', 'html']).default('json'),
});

export const CreateInspectionLinkSchema = z.object({
  siteId: z.string().uuid(),
  // Hard ceiling of 7 days, mirrored by a CHECK constraint. A link that never
  // expires becomes a permanent unauthenticated window onto wage data.
  expiresInHours: z.number().int().min(1).max(168).default(48),
  registerTypes: z.array(RegisterTypeSchema).min(1).default(['MUSTER_ROLL', 'WAGE_REGISTER']),
  label: z.string().trim().max(120).optional(),
});
