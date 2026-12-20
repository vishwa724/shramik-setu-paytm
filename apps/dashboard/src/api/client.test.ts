import { describe, expect, it } from 'vitest';
import {
  ApiProblem,
  contractorScores,
  isSignedIn,
  listSites,
  requestOtp,
  verifyOtp,
} from './client';
import { deferred, json, seedSession, SESSION_KEY, stubFetch } from '../test/helpers';

/**
 * API client.
 *
 * The refresh path is the risky part. Several panels load at once on the sites
 * page, and a naive implementation would fire a refresh from each — rotating
 * the first result away and tripping the server's reuse detection, which
 * revokes the whole token family and signs the user out. The Android side has
 * the identical hazard; both are tested.
 */
describe('API client', () => {
  describe('token refresh', () => {
    it('uses a token that still has plenty of life', async () => {
      seedSession(15 * 60_000);
      const calls = stubFetch({
        '/v1/sites': () => json([{ id: 's1', name: 'Site' }]),
      });

      await listSites();

      expect(calls.filter((c) => c.url.includes('/refresh'))).toHaveLength(0);
      expect(calls[0]!.url).toContain('/v1/sites');
    });

    it('refreshes a token inside the expiry margin', async () => {
      // 30 seconds left, inside the two-minute margin: a request that starts
      // valid could otherwise arrive expired.
      seedSession(30_000);
      const calls = stubFetch({
        '/v1/auth/refresh': () =>
          json({
            accessToken: 'access-1',
            refreshToken: 'refresh-1',
            expiresInSec: 900,
            principal: { userId: 'user-1', role: 'COMPLIANCE_MANAGER' },
          }),
        '/v1/sites': () => json([]),
      });

      await listSites();

      const refreshes = calls.filter((c) => c.url.includes('/refresh'));
      expect(refreshes).toHaveLength(1);

      // The rotated pair is persisted, so the next call does not refresh again.
      const stored = JSON.parse(localStorage.getItem(SESSION_KEY)!);
      expect(stored.accessToken).toBe('access-1');
      expect(stored.refreshToken).toBe('refresh-1');
    });

    it('serialises concurrent refreshes into exactly one', async () => {
      seedSession(10_000);
      const gate = deferred<void>();
      let refreshCount = 0;

      stubFetch({
        '/v1/auth/refresh': async () => {
          refreshCount += 1;
          // Hold the refresh open so all callers pile up behind it.
          await gate.promise;
          return json({
            accessToken: 'access-1',
            refreshToken: 'refresh-1',
            expiresInSec: 900,
            principal: { userId: 'user-1', role: 'COMPLIANCE_MANAGER' },
          });
        },
        '/v1/sites': () => json([]),
        '/v1/compliance/contractor-scores': () => json([]),
      });

      // Several panels loading at once, as on the sites page.
      const inFlight = [
        listSites(),
        listSites(),
        contractorScores(),
        listSites(),
        contractorScores(),
      ];
      gate.resolve();
      await Promise.all(inFlight);

      // Five refreshes would rotate the first result away and trip the
      // server's reuse detection, killing the session.
      expect(refreshCount).toBe(1);
    });

    it('clears the session when a refresh is refused', async () => {
      seedSession(10_000);
      stubFetch({
        '/v1/auth/refresh': () =>
          json({ title: 'Invalid refresh token', errorCode: 'UNAUTHENTICATED' }, 401),
      });

      // A dead or reused refresh token means the session is gone. Clear it
      // rather than loop against a server that will keep saying no.
      await expect(listSites()).rejects.toBeInstanceOf(ApiProblem);
      expect(localStorage.getItem(SESSION_KEY)).toBeNull();
      expect(isSignedIn()).toBe(false);
    });

    it('rejects an authenticated call with no session at all', async () => {
      stubFetch({ '/v1/sites': () => json([]) });

      await expect(listSites()).rejects.toMatchObject({
        errorCode: 'UNAUTHENTICATED',
      });
    });
  });

  describe('error handling', () => {
    it('surfaces the server’s problem detail, not a generic message', async () => {
      seedSession();
      stubFetch({
        '/v1/sites': () =>
          json(
            {
              title: 'Not permitted',
              detail: 'That organisation is outside your chain.',
              errorCode: 'FORBIDDEN',
              status: 403,
            },
            403,
          ),
      });

      // The server writes these messages carefully; showing "Request failed"
      // instead would discard the only useful part.
      await expect(listSites()).rejects.toMatchObject({
        status: 403,
        errorCode: 'FORBIDDEN',
        message: 'That organisation is outside your chain.',
      });
    });

    it('survives a non-JSON error body', async () => {
      seedSession();
      stubFetch({
        '/v1/sites': () => new Response('<html>502</html>', { status: 502 }),
      });

      await expect(listSites()).rejects.toMatchObject({ status: 502 });
    });
  });

  describe('sign in', () => {
    it('passes the voice preference through', async () => {
      const calls = stubFetch({
        '/v1/auth/otp': () =>
          json({ challengeId: 'c1', expiresInSec: 300, channel: 'VOICE', usedFallback: false }),
      });

      const res = await requestOtp('9810012345', true);

      expect(res.channel).toBe('VOICE');
      expect(calls[0]!.body).toMatchObject({ mobile: '9810012345', preferVoice: true });
    });

    it('stores the session on a successful verify', async () => {
      stubFetch({
        '/v1/auth/verify': () =>
          json({
            accessToken: 'a1',
            refreshToken: 'r1',
            expiresInSec: 900,
            principal: {
              userId: 'user-9',
              role: 'COMPLIANCE_MANAGER',
              organisationId: 'org-1',
              workerId: null,
            },
          }),
      });

      const principal = await verifyOtp('c1', '123456');

      expect(principal.role).toBe('COMPLIANCE_MANAGER');
      expect(isSignedIn()).toBe(true);
      const stored = JSON.parse(localStorage.getItem(SESSION_KEY)!);
      expect(stored.expiresAt).toBeGreaterThan(Date.now());
    });

    it('leaves no session behind when the code is wrong', async () => {
      stubFetch({
        '/v1/auth/verify': () =>
          json(
            {
              title: 'Invalid or expired verification code',
              errorCode: 'UNAUTHENTICATED',
            },
            401,
          ),
      });

      await expect(verifyOtp('c1', '000000')).rejects.toBeInstanceOf(ApiProblem);
      expect(isSignedIn()).toBe(false);
    });
  });
});
