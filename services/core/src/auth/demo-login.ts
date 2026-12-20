import type { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';

/**
 * A narrowly-scoped login path for demonstrations.
 *
 * WHY THIS EXISTS
 *
 * A demo runs the production configuration, because demonstrating something
 * other than what would be deployed is worthless. But production deliberately
 * closes both routes to an OTP code: the console delivery provider refuses to
 * run, and the code is never returned in the response. With no carrier
 * credentials — and DLT template registration taking weeks — a hosted demo
 * comes up perfectly healthy and nobody can sign in. CI proved exactly that.
 *
 * WHAT THIS IS NOT
 *
 * It is not a way to log in as anyone. It is a reserved block of mobile
 * numbers that hold no real person's data, for which the code is returned in
 * the API response instead of being carried by a carrier.
 *
 * THE GUARDRAILS, AND WHY EACH ONE
 *
 *   1. Off unless DEMO_LOGIN_PREFIX is explicitly set. There is no default and
 *      no "enabled in staging" convenience — someone has to mean it.
 *   2. The prefix must be at least six digits. A short prefix would cover
 *      millions of real numbers; "9" would cover most of India.
 *   3. It applies ONLY to mobiles that start with the prefix. Every other
 *      number follows the production path exactly, unchanged.
 *   4. A malformed prefix disables the feature rather than widening it. The
 *      failure mode of a misconfiguration must be "nobody can demo", never
 *      "anyone can log in".
 *   5. It announces itself loudly at boot, so a deployment that still has it
 *      set cannot do so quietly.
 *
 * The reserved block is 900000xxxx, which the demo seed uses and which holds
 * only invented people.
 */
export class DemoLogin {
  private static readonly MIN_PREFIX_LENGTH = 6;
  private static readonly log = new Logger('DemoLogin');
  private static announced = false;

  /**
   * The configured prefix, or null when the feature is off.
   *
   * Anything that fails validation returns null — the safe direction.
   */
  static prefix(config: ConfigService): string | null {
    const raw = config.get<string>('DEMO_LOGIN_PREFIX')?.trim();
    if (!raw) return null;

    // `\d*` not `\d+`, so a single digit falls through to the length check
    // below and gets the accurate reason rather than "not a valid prefix".
    if (!/^[6-9]\d*$/.test(raw)) {
      DemoLogin.warnOnce(
        `DEMO_LOGIN_PREFIX "${raw}" is not a valid Indian mobile prefix. ` +
          `Demo login is DISABLED.`,
      );
      return null;
    }

    if (raw.length < DemoLogin.MIN_PREFIX_LENGTH) {
      DemoLogin.warnOnce(
        `DEMO_LOGIN_PREFIX "${raw}" is shorter than ${DemoLogin.MIN_PREFIX_LENGTH} digits and ` +
          `would cover real numbers. Demo login is DISABLED.`,
      );
      return null;
    }

    if (raw.length > 10) {
      DemoLogin.warnOnce(`DEMO_LOGIN_PREFIX "${raw}" is longer than a mobile number. Demo login is DISABLED.`);
      return null;
    }

    DemoLogin.announceOnce(raw);
    return raw;
  }

  /** True only for a mobile inside the configured demo block. */
  static isDemoMobile(config: ConfigService, mobile: string | undefined): boolean {
    const prefix = DemoLogin.prefix(config);
    if (!prefix || !mobile) return false;
    return mobile.startsWith(prefix);
  }

  /** Test seam — the announcement is once per process, not once per call. */
  static resetAnnouncement(): void {
    DemoLogin.announced = false;
  }

  private static announceOnce(prefix: string): void {
    if (DemoLogin.announced) return;
    DemoLogin.announced = true;
    DemoLogin.log.warn(
      `DEMO LOGIN IS ENABLED for mobiles starting ${prefix}. ` +
        `Verification codes for that block are returned in the API response ` +
        `instead of being sent. Every other number is unaffected. ` +
        `Unset DEMO_LOGIN_PREFIX before this serves a real worker.`,
    );
  }

  private static warnOnce(message: string): void {
    if (DemoLogin.announced) return;
    DemoLogin.announced = true;
    DemoLogin.log.error(message);
  }
}
