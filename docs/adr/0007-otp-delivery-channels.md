# ADR 0007 — Voice is a first-class OTP channel, not a fallback

**Status:** Accepted · 2026-08

## Context

Authentication is OTP to a mobile number (ADR 0004). The obvious delivery
channel is SMS.

But a large share of the workforce this platform exists for cannot read an SMS
in any script. For them SMS is not a slightly worse channel — it is a channel
that does not work at all. A system that sends SMS first and offers voice only
after a failure has excluded those workers by default, because the SMS will
"succeed": it will be delivered to the handset and never read.

## Decision

Two channels, both first-class:

- **SMS** via MSG91, DLT-template aware
- **Voice** via Exotel, reading the code aloud

The first channel is chosen from the recipient's language, not from a global
default. Bhojpuri and Maithili speakers get a call. Anyone can override the
choice per request, and the choice is recorded.

Failure falls back in **either** direction, and the response reports which
channel actually carried the code rather than which one was intended.

## Voice script design

Written to be heard once, on a speakerphone, on a noisy site, by someone
writing digits on their hand:

- digits spoken **individually** — "four, two, seven", never "four hundred
  and twenty-seven"
- the whole code repeated **twice**, with a pause
- the caller identified first, because an unknown number is usually ignored
- the warning last, once the listener already has the digits

## Operational consequences

**Every attempt is recorded.** "I never got the code" is the most common
support call in any OTP system, and on a site at 7am it decides whether a gang
gets marked present. `otp_delivery_health` reports per-hour success by channel
and provider.

**A silent SMS failure is invisible without this.** It presents as workers
refusing to use the app, and gets diagnosed as an adoption problem.

## Guard rails, both tested

- The console provider **refuses to operate** when `NODE_ENV=production`.
  Writing codes to a log in production would mean nobody can log in and
  nothing appears broken — the worst available failure.
- MSG91 **refuses to send** against an unregistered DLT template id.
  TRAI-registered templates are mandatory for transactional SMS in India and
  carriers drop unregistered messages without reporting an error, which is
  indistinguishable from a worker not receiving the code.

## What remains

- **DLT template ids are placeholders.** Each language's template must be
  registered against the sending entity before a pilot. The provider fails
  closed until then, deliberately.
- **TTS quality is the provider's.** Bhashini is the intended upgrade for the
  corridor languages: government-backed, free, and better on Bhojpuri and
  Maithili than commercial engines.
- **WhatsApp is enumerated but not implemented.** It is the cheapest channel
  and the one Vahan built a business on, but it assumes literacy and a
  smartphone, so it ranks behind voice for this population.
