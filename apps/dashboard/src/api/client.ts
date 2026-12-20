/**
 * API client.
 *
 * Mirrors the server's RFC 9457 problem contract and its silent token
 * refresh, so a compliance manager reviewing a long list of flags is never
 * bounced to a login screen mid-task.
 */

export interface Principal {
  userId: string;
  role: string;
  organisationId: string | null;
  workerId: string | null;
}

export interface Session {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  principal: Principal;
}

export class ApiProblem extends Error {
  constructor(
    readonly status: number,
    readonly errorCode: string,
    readonly detail: string,
    readonly title: string,
  ) {
    super(detail || title);
  }
}

const SESSION_KEY = 'shramik.session';
/** Refresh this far ahead of expiry, matching the app's margin. */
const REFRESH_MARGIN_MS = 120_000;

function loadSession(): Session | null {
  const raw = localStorage.getItem(SESSION_KEY);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as Session;
  } catch {
    return null;
  }
}

function saveSession(session: Session): void {
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
}

export function clearSession(): void {
  localStorage.removeItem(SESSION_KEY);
}

export function currentPrincipal(): Principal | null {
  return loadSession()?.principal ?? null;
}

export function isSignedIn(): boolean {
  return loadSession() !== null;
}

/**
 * Serialises refresh. Several panels load at once on the sites page, and
 * refreshing concurrently would rotate the first result away and trip the
 * server's reuse detection — killing the session.
 */
let refreshInFlight: Promise<string | null> | null = null;

async function accessToken(): Promise<string | null> {
  const session = loadSession();
  if (!session) return null;
  if (Date.now() < session.expiresAt - REFRESH_MARGIN_MS) {
    return session.accessToken;
  }
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      try {
        const res = await fetch('/v1/auth/refresh', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken: session.refreshToken }),
        });
        if (!res.ok) {
          // A refused refresh means the token is dead or was reused. Clear it
          // rather than loop against a server that will keep saying no.
          clearSession();
          return null;
        }
        const body = await res.json();
        saveSession({
          accessToken: body.accessToken,
          refreshToken: body.refreshToken,
          expiresAt: Date.now() + body.expiresInSec * 1000,
          principal: body.principal,
        });
        return body.accessToken as string;
      } finally {
        refreshInFlight = null;
      }
    })();
  }
  return refreshInFlight;
}

async function request<T>(
  path: string,
  init: RequestInit = {},
  authenticated = true,
): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set('Content-Type', 'application/json');

  if (authenticated) {
    const token = await accessToken();
    if (!token) throw new ApiProblem(401, 'UNAUTHENTICATED', 'Please sign in again.', '');
    headers.set('Authorization', `Bearer ${token}`);
  }

  const res = await fetch(path, { ...init, headers });

  if (res.status === 204) return undefined as T;

  const contentType = res.headers.get('content-type') ?? '';
  if (!res.ok) {
    if (contentType.includes('json')) {
      const problem = await res.json().catch(() => ({}));
      throw new ApiProblem(
        res.status,
        problem.errorCode ?? 'UNKNOWN',
        problem.detail ?? problem.title ?? res.statusText,
        problem.title ?? '',
      );
    }
    throw new ApiProblem(res.status, 'UNKNOWN', res.statusText, '');
  }

  if (contentType.includes('json')) return res.json() as Promise<T>;
  return res.text() as unknown as T;
}

/* ─────────────────────────── auth ─────────────────────────── */

export async function requestOtp(
  mobile: string,
  preferVoice: boolean,
): Promise<{
  challengeId: string;
  channel: string | null;
  usedFallback: boolean;
  expiresInSec: number;
  devCode?: string;
}> {
  return request(
    '/v1/auth/otp',
    { method: 'POST', body: JSON.stringify({ mobile, preferVoice }) },
    false,
  );
}

export async function verifyOtp(challengeId: string, code: string): Promise<Principal> {
  const body = await request<{
    accessToken: string;
    refreshToken: string;
    expiresInSec: number;
    principal: Principal;
  }>(
    '/v1/auth/verify',
    { method: 'POST', body: JSON.stringify({ challengeId, code }) },
    false,
  );
  saveSession({
    accessToken: body.accessToken,
    refreshToken: body.refreshToken,
    expiresAt: Date.now() + body.expiresInSec * 1000,
    principal: body.principal,
  });
  return body.principal;
}

export async function signOut(): Promise<void> {
  const session = loadSession();
  if (session) {
    await request(
      '/v1/auth/logout',
      { method: 'POST', body: JSON.stringify({ refreshToken: session.refreshToken }) },
      false,
    ).catch(() => undefined);
  }
  clearSession();
}

/* ─────────────────────────── domain ─────────────────────────── */

export interface SiteRow {
  id: string;
  name: string;
  district: string;
  state: string;
  status: string;
  activeWorkers: number;
  wageCycle: string;
  wageDueDay: number;
}

export const listSites = () => request<SiteRow[]>('/v1/sites');

export interface Headcount {
  siteId: string;
  date: string;
  deployedCount: number;
  presentToday: number;
  inductionPending: number;
  flaggedToday: number;
}

export const headcount = (siteId: string, date?: string) =>
  request<Headcount>(
    `/v1/attendance/headcount/${siteId}${date ? `?date=${date}` : ''}`,
  );

export interface FlaggedAttendance {
  id: string;
  workDate: string;
  workerName: string;
  shramikId: string;
  contractorName: string;
  siteName: string;
  status: string;
  hoursWorked: number;
  anomalyFlags: string[];
  explanations: string[];
  capturedAt: string;
  syncedAt: string;
  geoAccuracyM: number | null;
  accruedDisplay: string;
  workerConfirmed: boolean | null;
  reviewedAt: string | null;
  reviewOutcome: string | null;
}

export const listFlagged = (params: {
  siteId?: string;
  includeReviewed?: boolean;
  limit?: number;
}) => {
  const q = new URLSearchParams();
  if (params.siteId) q.set('siteId', params.siteId);
  if (params.includeReviewed) q.set('includeReviewed', 'true');
  if (params.limit) q.set('limit', String(params.limit));
  return request<{ items: FlaggedAttendance[]; unreviewedTotal: number }>(
    `/v1/compliance/flagged?${q}`,
  );
};

export type ReviewOutcome =
  | 'LEGITIMATE'
  | 'CORRECTED'
  | 'SUSPECTED_FRAUD'
  | 'UNRESOLVED';

export const reviewFlag = (
  id: string,
  workDate: string,
  outcome: ReviewOutcome,
  note?: string,
) =>
  request(`/v1/compliance/flagged/${id}/review?workDate=${workDate}`, {
    method: 'POST',
    body: JSON.stringify({ outcome, note }),
  });

export interface ContractorScore {
  contractorId: string;
  contractorName: string;
  licenceNumber: string | null;
  licenceExpiry: string | null;
  activeWorkers: number;
  expectedMarks: number;
  actualMarks: number;
  captureRate: number;
  flaggedMarks: number;
  unreviewedFlags: number;
  minWageBreaches: number;
  workersWithoutInduction: number;
  score: number;
}

export const contractorScores = () =>
  request<ContractorScore[]>('/v1/compliance/contractor-scores');

export type RegisterType =
  | 'MUSTER_ROLL'
  | 'WAGE_REGISTER'
  | 'DEDUCTION_REGISTER'
  | 'OVERTIME_REGISTER'
  | 'REGISTER_OF_WORKERS'
  | 'ADVANCES_REGISTER';

export interface GeneratedRegister {
  header: {
    registerId: string;
    type: RegisterType;
    siteName: string;
    employerName: string;
    district: string;
    state: string;
    period: string;
    statutoryBasis: string[];
    rowCount: number;
    contentHash: string;
    generatedAt: string;
    warnings: string[];
  };
  columns: { key: string; label: string }[];
  rows: Record<string, unknown>[];
}

export const generateRegister = (
  siteId: string,
  type: RegisterType,
  period: string,
) =>
  request<GeneratedRegister>(
    `/v1/compliance/registers?siteId=${siteId}&type=${type}&period=${period}`,
  );

/** Download a register as CSV, with the session token attached. */
export async function downloadRegisterCsv(
  siteId: string,
  type: RegisterType,
  period: string,
): Promise<void> {
  const token = await accessToken();
  const res = await fetch(
    `/v1/compliance/registers?siteId=${siteId}&type=${type}&period=${period}&format=csv`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  if (!res.ok) throw new ApiProblem(res.status, 'UNKNOWN', 'Download failed', '');
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${type.toLowerCase()}-${period}.csv`;
  a.click();
  URL.revokeObjectURL(url);
}

export const createInspectionLink = (
  siteId: string,
  expiresInHours: number,
  registerTypes: RegisterType[],
  label?: string,
) =>
  request<{ id: string; token: string; expiresAt: string; note: string }>(
    '/v1/compliance/inspection-links',
    {
      method: 'POST',
      body: JSON.stringify({ siteId, expiresInHours, registerTypes, label }),
    },
  );

/* ─────────────────────── user administration ─────────────────────── */

/**
 * Roles an administrator may assign.
 *
 * Mirrors the server DTO deliberately, which is narrower than the database
 * constraint: PLATFORM_ADMIN is not grantable over the API at all, because it
 * reaches every tenant. Offering it in a dropdown would promise something the
 * server refuses.
 */
export const ASSIGNABLE_ROLES = [
  'SUPERVISOR',
  'CONTRACTOR_ADMIN',
  'EMPLOYER_ADMIN',
  'COMPLIANCE_MANAGER',
  'FIELD_AGENT',
  'OMBUDSMAN',
  'WORKER',
] as const;

export type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];

export interface AdminUser {
  id: string;
  mobile: string;
  fullName: string;
  role: string;
  organisationId: string | null;
  organisationName: string | null;
  workerId: string | null;
  language: string;
  isActive: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface UserFilter {
  q?: string;
  role?: string;
  includeInactive?: boolean;
  limit?: number;
  offset?: number;
}

export const listUsers = (filter: UserFilter = {}) => {
  const p = new URLSearchParams();
  if (filter.q) p.set('q', filter.q);
  if (filter.role) p.set('role', filter.role);
  if (filter.includeInactive) p.set('includeInactive', 'true');
  p.set('limit', String(filter.limit ?? 100));
  if (filter.offset) p.set('offset', String(filter.offset));
  return request<{ items: AdminUser[]; total: number }>(`/v1/admin/users?${p}`);
};

export const createUser = (body: {
  mobile: string;
  fullName: string;
  role: AssignableRole;
  organisationId?: string;
  workerId?: string;
  language?: string;
}) =>
  request<AdminUser>('/v1/admin/users', {
    method: 'POST',
    body: JSON.stringify(body),
  });

/**
 * Change a role, move an organisation, or deactivate.
 *
 * There is no delete, by design on the server: a user id appears on
 * attendance marks, ledger entries and the audit log.
 */
export const updateUser = (
  id: string,
  body: { fullName?: string; role?: AssignableRole; isActive?: boolean },
) =>
  request<AdminUser>(`/v1/admin/users/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });

export const listOrganisations = () =>
  request<Array<{ id: string; displayName: string; legalName: string; orgType: string }>>(
    '/v1/organisations',
  );

/* ─────────────────────────── grievances ─────────────────────────── */

export type GrievanceStatus =
  | 'OPEN'
  | 'ACKNOWLEDGED'
  | 'IN_PROGRESS'
  | 'RESOLVED'
  | 'REJECTED'
  | 'WITHDRAWN';

export interface GrievanceStep {
  at: string;
  fromStatus: string | null;
  toStatus: string;
  note: string | null;
  actorName: string | null;
}

export interface Grievance {
  id: string;
  reference: string;
  workerId: string;
  workerName: string;
  shramikId: string;
  siteName: string | null;
  contractorName: string | null;
  category: string;
  status: GrievanceStatus;
  description: string | null;
  hasAudio: boolean;
  language: string;
  raisedChannel: string;
  /**
   * Whether the contractor this complaint concerns has been shown it.
   *
   * The single most consequential field on this screen. A grievance is
   * usually ABOUT the contractor who employs the complainant, so it reaches
   * the principal employer and the ombudsman at once and the contractor only
   * when somebody deliberately directs it.
   */
  disclosedToContractor: boolean;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
  history?: GrievanceStep[];
}

export const listGrievances = (status?: string) =>
  request<{ items: Grievance[]; openTotal: number }>(
    `/v1/grievances${status ? `?status=${status}` : ''}`,
  );

export const getGrievance = (id: string) => request<Grievance>(`/v1/grievances/${id}`);

/** Move a grievance along. A closing status requires a reason. */
export const updateGrievance = (
  id: string,
  body: { status: GrievanceStatus; note?: string },
) =>
  request<{ id: string; status: string }>(`/v1/grievances/${id}`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });

/** Show it to the contractor so they can answer it. One-way, and recorded. */
export const discloseGrievance = (id: string, note?: string) =>
  request<{ id: string; disclosedToContractor: boolean }>(
    `/v1/grievances/${id}/disclose`,
    { method: 'POST', body: JSON.stringify(note ? { note } : {}) },
  );

/* ────────────────────── welfare boards and claims ────────────────────── */

export interface Beneficiary {
  shramikId: string;
  fullName: string;
  dateOfBirth: string;
  gender: string;
  homeDistrict: string;
  homeState: string;
  eshramUan: string | null;
  identityLastFour: string | null;
  identityVerified: boolean;
  contractorName: string;
  trade: string | null;
  skillGrade: string | null;
  daysWorked: number;
  hoursWorked: number;
  earnedPaise: number;
}

export interface BeneficiaryList {
  site: { id: string; name: string; district: string; state: string; employerName: string };
  period: string;
  beneficiaries: Beneficiary[];
  summary: {
    workerCount: number;
    totalDaysWorked: number;
    totalEarnedPaise: number;
    /** Who cannot yet be registered at all. The number a board acts on. */
    withoutVerifiedIdentity: number;
  };
  note: string;
  generatedAt: string;
}

export const beneficiaries = (siteId: string, period: string) =>
  request<BeneficiaryList>(
    `/v1/welfare/beneficiaries?siteId=${siteId}&period=${period}`,
  );

export interface ClaimEvidence {
  worker: Record<string, unknown> & {
    shramikId: string;
    fullName: string;
    nextOfKin: { name: string; mobile: string; relationship: string } | null;
  };
  incidentDate: string;
  employment: Record<string, unknown> | null;
  attendanceOnTheDay: Record<string, unknown> | null;
  attendanceWindow: { workDate: string; status: string; hoursWorked: number }[];
  recentWages: { wagePeriod: string; netPaise: number }[];
  scope: string;
  contentHash: string;
  generatedAt: string;
}

export const claimEvidence = (workerId: string, incidentDate: string) =>
  request<ClaimEvidence>(
    `/v1/welfare/claims/${workerId}?incidentDate=${incidentDate}`,
  );

/* ─────────────────────────── lending (prototype, MOCK lender) ─────────────────────────── */

export interface LendingMetric {
  reportDate: string;
  advancesDisbursed: number;
  disbursedRupees: number;
  advancesDue: number;
  repaidWithin3Days: number;
  open: number;
  onTimeRate: number | null;
  target: number;
  killLine: number;
  status: 'NO_DATA' | 'ON_TARGET' | 'WATCH' | 'STOP';
}

export interface LendingBookRow {
  shramikId: string;
  consentedOn: string;
  daysWorked: number;
  daysUnderReview: number;
  earnedRupees: number;
  underReviewRupees: number;
  eligibleRupees: number;
  policyCeilingRupees: number;
  limitRupees: number;
  decision: 'OFFER' | 'DECLINE';
  pOnTime: number;
  reasons: { code: string; en: string }[];
  advance: { status: string; amountRupees: number; repayRupees: number; dueDate: string } | null;
}

export interface LendingBook {
  asOf: string;
  wagePeriod: string;
  lender: string;
  shared: string;
  metric: LendingMetric;
  workers: LendingBookRow[];
}

export interface AttendanceRiskRow {
  shramikId: string;
  name: string;
  site: string;
  marks: number;
  modelFlagged: number;
  ruleFlagged: number;
  maxScore: number;
  avgScore: number;
  topFeatures: Record<string, number>;
}

export interface AttendanceRisk {
  asOf: string;
  scoredAt: string | null;
  workers: AttendanceRiskRow[];
}

export interface ScoreRun {
  scored: number;
  flagged: number;
  newlyFlagged: number;
  threshold: number;
  modelVersion: string;
}

export interface PaydayRun {
  processed: number;
  results: { advanceId: string; result: string }[];
}

export const lendingBook = () => request<LendingBook>('/v1/advance/lending/book');
export const attendanceRisk = () => request<AttendanceRisk>('/v1/advance/lending/attendance-risk');
export const scoreAttendance = () =>
  request<ScoreRun>('/v1/advance/lending/score-attendance', { method: 'POST', body: '{}' });
export const simulatePayday = () =>
  request<PaydayRun>('/v1/advance/sandbox/payday', { method: 'POST', body: '{}' });

/* ── State labour departments: aggregate view of one state ── */

export interface JurisdictionOverview {
  jurisdiction: string;
  role: 'DESTINATION' | 'SOURCE';
  period: { from: string; to: string };
  workers: number;
  sites: number;
  contractors: number;
  daysWorked: number;
  hoursWorked: number;
  wagesAccruedPaise: number;
  note: string;
}

export interface CorridorLeg {
  state: string;
  district: string;
  workers: number;
  daysWorked: number;
}

export interface JurisdictionCorridor {
  jurisdiction: string;
  direction: 'INBOUND' | 'OUTBOUND';
  period: { from: string; to: string };
  legs: CorridorLeg[];
}

export const jurisdictionOverview = () =>
  request<JurisdictionOverview>('/v1/jurisdiction/overview');
export const jurisdictionCorridor = () =>
  request<JurisdictionCorridor>('/v1/jurisdiction/corridor');
