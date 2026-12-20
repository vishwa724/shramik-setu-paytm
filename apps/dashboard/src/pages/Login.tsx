import { useState } from 'react';
import { requestOtp, verifyOtp } from '../api/client';

/**
 * Sign in. OTP only, no password — same reasoning as ADR 0004.
 *
 * The voice option sits beside the SMS button rather than hidden behind
 * "having trouble?", for consistency with the supervisor app and because a
 * site office is a noisy place where a call is sometimes simply easier.
 */
export function Login({ onSignedIn }: { onSignedIn: () => void }) {
  const [mobile, setMobile] = useState('');
  const [code, setCode] = useState('');
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [channel, setChannel] = useState<string | null>(null);
  const [usedFallback, setUsedFallback] = useState(false);
  const [devCode, setDevCode] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(preferVoice: boolean) {
    setBusy(true);
    setError(null);
    try {
      const res = await requestOtp(mobile, preferVoice);
      setChallengeId(res.challengeId);
      setChannel(res.channel);
      setUsedFallback(res.usedFallback);
      setDevCode(res.devCode);
      setCode('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send a code');
    } finally {
      setBusy(false);
    }
  }

  async function verify() {
    setBusy(true);
    setError(null);
    try {
      await verifyOtp(challengeId!, code);
      onSignedIn();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That code is wrong or has expired');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="login">
      <div className="card">
        <h2 style={{ margin: '0 0 2px', color: 'var(--navy)' }}>Shramik Setu</h2>
        <div className="muted" style={{ marginBottom: 22 }}>Compliance</div>

        {error && <div className="err-box">{error}</div>}

        {!challengeId ? (
          <>
            <div className="field">
              <label htmlFor="mobile">Your mobile number</label>
              <input
                id="mobile"
                value={mobile}
                onChange={(e) => setMobile(e.target.value.replace(/\D/g, '').slice(0, 10))}
                placeholder="10 digits"
                inputMode="numeric"
                style={{ fontSize: 17, letterSpacing: 1 }}
              />
            </div>
            <button
              className="primary"
              style={{ width: '100%', marginBottom: 8 }}
              disabled={mobile.length !== 10 || busy}
              onClick={() => void send(false)}
            >
              {busy ? 'Sending…' : 'Send code by SMS'}
            </button>
            <button
              style={{ width: '100%' }}
              disabled={mobile.length !== 10 || busy}
              onClick={() => void send(true)}
            >
              Call me instead
            </button>
          </>
        ) : (
          <>
            <div className="muted" style={{ marginBottom: 14 }}>
              {channel === 'VOICE' && usedFallback
                ? `We could not send an SMS, so we are calling ${mobile}.`
                : channel === 'VOICE'
                  ? `We are calling ${mobile} and will read out the code.`
                  : usedFallback
                    ? `The call did not connect, so we sent an SMS to ${mobile}.`
                    : `Sent to ${mobile}.`}
            </div>
            <div className="field">
              <label htmlFor="code">Six-digit code</label>
              <input
                id="code"
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                inputMode="numeric"
                style={{ fontSize: 22, letterSpacing: 8, textAlign: 'center' }}
              />
            </div>
            {devCode && (
              <div className="warn-box">Development build — code is {devCode}</div>
            )}
            <button
              className="primary"
              style={{ width: '100%', marginBottom: 8 }}
              disabled={code.length !== 6 || busy}
              onClick={() => void verify()}
            >
              {busy ? 'Signing in…' : 'Sign in'}
            </button>
            <button style={{ width: '100%' }} onClick={() => setChallengeId(null)}>
              Change number
            </button>
          </>
        )}
      </div>
    </div>
  );
}
