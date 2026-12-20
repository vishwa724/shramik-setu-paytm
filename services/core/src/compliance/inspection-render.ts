/**
 * The page an inspection link opens onto.
 *
 * Written for a specific reader: a labour inspector standing at a site gate,
 * on their own phone, on a connection they do not control, who has never seen
 * this system before and has no account on it. They were handed a link.
 *
 * Consequences of that reader, all deliberate:
 *
 *   - No JavaScript, no external fonts, no CDN. It renders on whatever browser
 *     the phone shipped with, including one several years old.
 *   - Registers are offered as links, not built from typed parameters. Asking
 *     someone to guess the format of a wage period is how this ends in an
 *     error message.
 *   - Errors are HTML, not JSON. An inspector shown a Problem Details envelope
 *     concludes the system is broken, and they are not wrong to.
 *   - The expiry and the site are stated up front, because the first question
 *     an inspector has is whether they are looking at the right site.
 */

const esc = (v: unknown): string =>
  String(v ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** Shared chrome, so the index and the error pages cannot drift apart. */
function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<style>
  :root { color-scheme: light; }
  body { font-family: Cambria, Georgia, serif; margin: 0; color: #1a2733;
         background: #f4f6f8; }
  main { max-width: 640px; margin: 0 auto; padding: 20px 16px 48px; }
  h1 { font-size: 21px; margin: 0 0 4px; color: #1f3a5f; }
  .sub { color: #5a6b7b; font-size: 13.5px; margin: 0 0 18px; }
  .card { background: #fff; border: 1px solid #d7e0e8; padding: 16px; margin-bottom: 16px; }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: 4px 14px;
       font-size: 13px; margin: 0; }
  dt { color: #5a6b7b; }
  h2 { font-size: 14px; text-transform: uppercase; letter-spacing: .06em;
       color: #5a6b7b; margin: 22px 0 8px; font-family: Calibri, Arial, sans-serif; }
  ul.regs { list-style: none; margin: 0; padding: 0; }
  ul.regs li { border-bottom: 1px solid #e6edf3; }
  ul.regs li:last-child { border-bottom: 0; }
  a.reg { display: block; padding: 13px 4px; text-decoration: none; color: #1f3a5f;
          font-size: 15px; }
  a.reg:hover, a.reg:focus { background: #eef4fa; outline: none; }
  a.reg span { display: block; color: #5a6b7b; font-size: 12.5px;
               font-family: Calibri, Arial, sans-serif; }
  .notice { border: 1px solid #c08a2e; background: #fdf6e8; padding: 12px 14px;
            font-size: 13px; }
  .stop { border: 1px solid #a8412a; background: #fbeae6; padding: 14px 16px;
          font-size: 14px; }
  footer { margin-top: 22px; font-size: 11.5px; color: #5a6b7b;
           font-family: Calibri, Arial, sans-serif; line-height: 1.6; }
</style></head><body><main>
${body}
</main></body></html>`;
}

const REGISTER_LABELS: Record<string, { name: string; note: string }> = {
  MUSTER_ROLL: {
    name: 'Muster Roll',
    note: 'Daily attendance for every worker on this site',
  },
  WAGE_REGISTER: {
    name: 'Wage Register',
    note: 'Days worked, rate, and amount payable',
  },
  DEDUCTION_REGISTER: {
    name: 'Register of Deductions',
    note: 'Every deduction, with its reason',
  },
  OVERTIME_REGISTER: {
    name: 'Overtime Register',
    note: 'Hours worked beyond the normal day',
  },
  REGISTER_OF_WORKERS: {
    name: 'Register of Workers',
    note: 'Everyone engaged on this site, with their contractor',
  },
  ADVANCES_REGISTER: {
    name: 'Register of Advances',
    note: 'Advances paid and recovery against them',
  },
};

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function monthLabel(period: string): string {
  const [year, month] = period.split('-');
  const name = MONTHS[Number(month) - 1];
  return name ? `${name} ${year}` : period;
}

export interface InspectionIndex {
  siteName: string;
  employerName: string;
  district: string | null;
  state: string;
  label: string | null;
  expiresAt: string;
  registerTypes: string[];
  periods: string[];
  hasAttendance: boolean;
}

export function inspectionIndexHtml(idx: InspectionIndex, token: string): string {
  const expires = idx.expiresAt
    ? new Date(idx.expiresAt).toLocaleString('en-IN', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'Asia/Kolkata',
      })
    : '';

  const location = [idx.district, idx.state].filter(Boolean).join(', ');

  const noAttendanceNotice = idx.hasAttendance
    ? ''
    : `<div class="notice">No attendance has been recorded for this site yet.
        The registers below will open, and will be empty. That is a statement
        about the site, not a fault in this page.</div>`;

  const registers = idx.periods.length
    ? idx.registerTypes
        .map((type) => {
          const meta = REGISTER_LABELS[type] ?? {
            name: type.replace(/_/g, ' '),
            note: '',
          };
          const items = idx.periods
            .map(
              (p) =>
                `<li><a class="reg" href="/v1/compliance/inspect?token=${encodeURIComponent(
                  token,
                )}&amp;type=${encodeURIComponent(type)}&amp;period=${encodeURIComponent(p)}">` +
                `${esc(monthLabel(p))}<span>${esc(meta.note)}</span></a></li>`,
            )
            .join('');
          return `<h2>${esc(meta.name)}</h2><div class="card"><ul class="regs">${items}</ul></div>`;
        })
        .join('')
    : `<div class="notice">No attendance has been recorded for this site yet, so
        there is nothing to show. This is not an error — the site may have opened
        recently.</div>`;

  return page(
    `Inspection — ${idx.siteName}`,
    `<h1>${esc(idx.siteName)}</h1>
<p class="sub">${esc(idx.employerName)}${location ? ` · ${esc(location)}` : ''}</p>

<div class="card"><dl>
  <dt>Principal employer</dt><dd>${esc(idx.employerName)}</dd>
  ${idx.district ? `<dt>Location</dt><dd>${esc(location)}</dd>` : ''}
  ${idx.label ? `<dt>Issued for</dt><dd>${esc(idx.label)}</dd>` : ''}
  ${expires ? `<dt>Link valid until</dt><dd>${esc(expires)}</dd>` : ''}
</dl></div>

${noAttendanceNotice}
${registers}

<footer>
  Each register is generated from the wage ledger at the moment you open it,
  not from a stored copy, and carries a verification hash. Ledger entries
  cannot be altered or deleted once written.<br><br>
  This link is read-only, limited to this site, and expires. Access is recorded.
</footer>`,
  );
}

/**
 * An error an inspector can act on.
 *
 * The equivalent JSON told them the truth in a form they could do nothing
 * with. This says what happened and what to do about it.
 */
export function inspectionErrorHtml(title: string, detail: string): string {
  return page(
    title,
    `<h1>${esc(title)}</h1>
<div class="stop">
  <p style="margin:0">${esc(detail)}</p>
</div>
<footer>Nothing is wrong with your device. Inspection links are deliberately
short-lived and limited to one site.</footer>`,
  );
}
