# ADR 0004 — OTP-only authentication, no passwords

**Status:** Accepted · 2026-07

## Context

Users are site supervisors, contractor staff, compliance managers and workers.
The realistic conditions are a shared site handset, a ₹7,000 Android phone, and
low digital literacy. Password reset flows assume an email account most workers
do not have.

## Decision

Authentication is OTP to a mobile number. No passwords anywhere. Sessions are a
15-minute JWT plus a 30-day opaque refresh token that rotates on every use.

## Rationale

A password in this environment is shared within a week — written on a wall,
given to a colleague to mark attendance, reused across the gang. It creates the
appearance of authentication while attributing writes to the wrong person,
which is worse than no authentication at all, because the audit trail then lies.

A mobile number is already the identity anchor for this population and is
already required for wage notification.

## Controls

| Threat | Control |
|---|---|
| Brute force | 6 digits, 5 attempts, then a 30-minute account lock |
| Interception | 5-minute expiry, single use, superseded on re-request |
| Database compromise | Codes stored as HMAC-SHA256 under a server pepper, never in clear |
| Timing attack | Constant-time comparison |
| SMS bombing a worker | 3 requests per mobile per 15 minutes |
| SMS-cost abuse | 15 requests per IP per 15 minutes |
| User enumeration | Identical response and shape whether or not the mobile is registered |
| Refresh token theft | Rotation with family-wide revocation on reuse |

## Consequences

**Good.** No credential to share, no reset flow, no password database.
Attribution in the audit log is meaningful.

**Bad.** A dependency on SMS deliverability, which is imperfect in rural India.
Mitigated by a voice-call fallback — necessary anyway, since a large share of
this workforce cannot read an SMS.

**Accepted.** SIM-swap is not defended against. Adding device binding as a
second factor is the next step if it becomes a real risk; the `device_id`
column is already carried on both challenges and tokens.

## Refresh reuse: why both parties are logged out

On detected reuse the whole token family is revoked, which signs out the
legitimate user as well as the thief. This is deliberate. The server cannot
tell which party is which, and an interrupted session is a far better outcome
than a silently hijacked one on a system that moves wages.
