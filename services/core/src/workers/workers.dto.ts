import { z } from 'zod';

const MOBILE = /^[6-9]\d{9}$/;
const ESHRAM = /^\d{12}$/;

export const StateCode = z.enum([
  'DL', 'UP', 'BR', 'HR', 'MH', 'KA', 'TN', 'TS',
  'GJ', 'RJ', 'WB', 'OR', 'JH', 'MP', 'PB', 'AP',
]);

export const LanguageCode = z.enum([
  'hi-IN', 'en-IN', 'bho-IN', 'mai-IN', 'bn-IN', 'or-IN',
]);

export const ConsentPurpose = z.enum([
  'EMPLOYMENT', 'PAYMENT', 'INSURANCE', 'SKILLING', 'CREDIT', 'SHARING', 'MARKETING',
]);

export const ConsentChannel = z.enum([
  'SUPERVISOR_APP', 'IVR', 'WHATSAPP', 'PAPER', 'WORKER_APP', 'FIELD_AGENT',
]);

/**
 * Worker enrolment.
 *
 * `consentArtefactRef` is REQUIRED. It points at the recording of the privacy
 * notice being read aloud in the worker's language, with the worker's own voice
 * confirming. A boolean is not informed consent for a data principal who cannot
 * read the notice, and the DPDP Act requires evidence, not an assertion.
 */
export const EnrolWorkerSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  mobile: z.string().regex(MOBILE, 'Must be a 10-digit Indian mobile number'),
  alternateMobile: z.string().regex(MOBILE).optional(),
  dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Must be YYYY-MM-DD'),
  gender: z.enum(['M', 'F', 'O']),
  language: LanguageCode.default('hi-IN'),
  homeDistrict: z.string().trim().min(2).max(80),
  homeState: StateCode,
  eshramUan: z.string().regex(ESHRAM, 'e-Shram UAN is 12 digits').optional(),
  photoRef: z.string().max(500).optional(),
  emergencyName: z.string().trim().max(120).optional(),
  emergencyMobile: z.string().regex(MOBILE).optional(),
  emergencyRelationship: z.string().trim().max(40).optional(),

  consent: z.object({
    purpose: ConsentPurpose.default('EMPLOYMENT'),
    noticeVersion: z.string().min(1).max(20),
    language: LanguageCode,
    grantedVia: ConsentChannel,
    artefactRef: z.string().min(1, 'A consent artefact is mandatory').max(500),
  }),
});

export type EnrolWorkerDto = z.infer<typeof EnrolWorkerSchema>;

export const ListWorkersQuerySchema = z.object({
  siteId: z.string().uuid().optional(),
  status: z
    .enum(['PENDING_VERIFICATION', 'ACTIVE', 'DEPLOYED', 'INACTIVE', 'SUSPENDED'])
    .optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: z.string().optional(),
});

export type ListWorkersQuery = z.infer<typeof ListWorkersQuerySchema>;
