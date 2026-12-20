# Shramik Setu — Supervisor app

The app a site supervisor uses to mark a gang present at shift start.

## Status

**Sprint 4 complete.** The app runs end to end: sign in with a code, download
the roster, mark a gang offline, sync when signal returns.

| Piece | State |
|---|---|
| Offline attendance queue (Room) | ✅ Built, **13/13 tests** |
| Bulk sync with per-item settlement | ✅ Built |
| WorkManager background sync | ✅ Built |
| Attendance marking screen (Compose) | ✅ Built |
| **OTP login with voice option** | ✅ Built |
| **Session store + silent token refresh** | ✅ Built, **12/12 tests** |
| **Roster download and cache** | ✅ Built |
| **Navigation graph** | ✅ Built |
| Absence sheet (long press) | ⬜ Next |
| Sampled liveness capture | ⬜ Next |
| Hindi and corridor-language strings | ⬜ Next |

```bash
export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
./gradlew :app:testDebugUnitTest     # queue tests
./gradlew :app:assembleRelease       # ~1.3 MB minified
```

## The constraint that shapes everything

A supervisor marks 40–60 workers at shift start, standing up, in sunlight,
usually with no signal, and **he is not being paid to use this app**. If it is
slower than the paper register he will use the paper register.

So:

- **One tap per worker.** No dialog, no confirmation on the happy path. Long
  press opens absence reasons, which are rarer and deserve a deliberate gesture.
- **A tap never waits on the network.** It writes to disk and returns.
- **Unmarked workers sort to the top**, so the remaining work is always in
  front of him and he never scrolls hunting for who is left.
- **Colour is never the only signal** — every state also carries an icon and a
  word, for colour-blind users and for a screen washed out in direct sun.

## Why the queue is the careful part

Losing a mark means a worker is not paid for a day he worked. Two rules:

1. **A mark is committed to disk before anything else happens.**
2. **A mark leaves the queue only on an explicit server outcome** — never on a
   timeout, never on a guess.

`clientRef` is a UUID minted on the device at the moment of marking and never
changed. It is what makes a re-send safe: the server treats the same ref as the
same event, so a sync interrupted halfway simply runs again.

Behaviours the tests pin down:

| Situation | What happens |
|---|---|
| No signal | Everything stays queued, and **no retry budget is consumed** — a week underground must not exhaust the retries on marks nobody rejected |
| Crash mid-sync | Stranded `IN_FLIGHT` rows return to `PENDING` at startup |
| Server already had it | Settled as `DUPLICATE`, not retried forever |
| One bad event in a batch | The other 47 still land; the bad one is parked for a human |
| Server omits a row from its response | Retried, never presumed delivered |
| Repeated hard failure | Parked as `REJECTED` after 12 attempts so it stops blocking the queue |
| No GPS fix | The mark is still valid and still syncs |
| 48 workers marked offline | Drains in **one** request, not 48 |

## Deliberate choices

**No Hilt.** The graph is a handful of objects; another annotation processor
costs build time and APK size for no benefit at this scale.

**No destructive migration.** The queue may hold a day of unsynced attendance.
Wiping it on a schema change would silently destroy wages.

**Nothing is backed up or device-transferred.** The local database holds
unsynced attendance and a session token; restoring either onto another handset
would attribute marks to the wrong device.

**Location is optional, always.** A refused permission leaves the app fully
usable. Off-site marks are flagged server-side, never blocked — a worker must
never lose a day's wage because a phone could not see the sky under a slab.

## Sign-in and the session

OTP to a mobile number, no password (ADR 0004). **The voice option sits beside
the SMS button with equal weight**, not hidden behind "having trouble?" — for a
supervisor who cannot read an SMS it is the only channel that works, and
burying it makes it invisible to exactly the people who need it.

The access token lives fifteen minutes. A supervisor marking a 50-worker gang
will cross that boundary mid-task, so refresh is silent:

- refreshed two minutes ahead of expiry, since a request that starts valid can
  arrive expired over a slow site connection
- **fifty concurrent syncs trigger exactly one refresh** — refreshing fifty
  times would rotate the first result away and trip the server's reuse
  detection, killing the session
- **offline during refresh keeps the session** and hands back the existing
  token; signing someone out because their phone is in a basement would be
  absurd
- a *refused* refresh clears the session, rather than looping against a server
  that will keep saying no

## The roster

One request — `GET /v1/roster` — returns sites, gangs and every worker with the
**deployment id** attendance is recorded against. One call rather than three
because the supervisor pays for the data and often has a few seconds of signal
at the site gate.

On a failed refresh the existing cache is left completely untouched. A
supervisor with a week-old roster can still work; one with an empty roster
cannot.

An empty gang list never looks like a broken app: it says whether the phone is
offline or no gang has been assigned, and what to do about it.

## Not yet done

- Absence sheet on long press (the gesture is wired, the sheet is not)
- Sampled liveness capture (~1 worker in 4)
- Hindi and corridor-language strings; the UI is currently English only
- Instrumented tests on a device
