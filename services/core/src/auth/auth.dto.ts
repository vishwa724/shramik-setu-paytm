import { z } from 'zod';

export const RequestOtpSchema = z.object({
  mobile: z.string().regex(/^[6-9]\d{9}$/, 'Must be a 10-digit Indian mobile number'),
  // Voice delivery matters: a large share of this workforce cannot read an SMS.
  preferVoice: z.boolean().default(false),
  deviceId: z.string().max(128).optional(),
});
export type RequestOtpDto = z.infer<typeof RequestOtpSchema>;

export const VerifyOtpSchema = z.object({
  challengeId: z.string().uuid(),
  code: z.string().regex(/^\d{6}$/, 'Verification code is 6 digits'),
  deviceId: z.string().max(128).optional(),
});
export type VerifyOtpDto = z.infer<typeof VerifyOtpSchema>;

export const RefreshSchema = z.object({
  refreshToken: z.string().min(20).max(200),
  deviceId: z.string().max(128).optional(),
});
export type RefreshDto = z.infer<typeof RefreshSchema>;
