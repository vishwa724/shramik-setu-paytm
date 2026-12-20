/**
 * Register renderers.
 *
 * CSV because a site clerk lives in Excel. HTML because an inspector needs
 * something readable and printable without an account, and browser print is
 * a better fit than a PDF dependency at this stage.
 *
 * Both render the SAME data that was hashed, so a rendered copy can always be
 * checked against the recorded content hash.
 */
import type { GeneratedRegister } from './compliance.service';

export function toCsv(reg: GeneratedRegister): string {
  const esc = (v: unknown): string => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };

  const meta = [
    ['Register', reg.header.type.replace(/_/g, ' ')],
    ['Employer', reg.header.employerName],
    ['Site', reg.header.siteName],
    ['District', `${reg.header.district}, ${reg.header.state}`],
    ['Period', reg.header.period],
    ['Generated at', reg.header.generatedAt],
    ['Content hash', reg.header.contentHash],
    ...reg.header.statutoryBasis.map((b, i) => [i === 0 ? 'Statutory basis' : '', b]),
    ...reg.header.warnings.map((w, i) => [i === 0 ? 'Warnings' : '', w]),
  ];

  const lines: string[] = [];
  for (const row of meta) lines.push(row.map(esc).join(','));
  lines.push('');
  lines.push(reg.columns.map((c) => esc(c.label)).join(','));
  for (const row of reg.rows) {
    lines.push(reg.columns.map((c) => esc(row[c.key])).join(','));
  }
  return lines.join('\r\n');
}

export function toHtml(reg: GeneratedRegister): string {
  const esc = (v: unknown): string =>
    String(v ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');

  const warnings = reg.header.warnings.length
    ? `<div class="warn"><strong>Attention</strong><ul>${reg.header.warnings
        .map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>`
    : '';

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<title>${esc(reg.header.type.replace(/_/g, ' '))} — ${esc(reg.header.siteName)} — ${esc(reg.header.period)}</title>
<style>
  body { font-family: Cambria, Georgia, serif; margin: 24px; color: #1a2733; }
  h1 { font-size: 20px; margin: 0 0 4px; color: #1f3a5f; }
  .sub { color: #5a6b7b; font-size: 13px; margin-bottom: 16px; }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: 2px 16px;
       font-size: 12px; margin: 0 0 16px; }
  dt { color: #5a6b7b; }
  .warn { border: 1px solid #c08a2e; background: #fdf6e8; padding: 10px 14px;
          font-size: 12.5px; margin-bottom: 16px; }
  .warn ul { margin: 6px 0 0 18px; padding: 0; }
  table { border-collapse: collapse; width: 100%; font-size: 11.5px;
          font-family: Calibri, Arial, sans-serif; }
  th, td { border: 1px solid #c9d6e2; padding: 4px 6px; text-align: left; }
  th { background: #eef2f6; color: #1f3a5f; font-weight: 600; }
  tr:nth-child(even) td { background: #fafcfe; }
  .hash { font-family: Menlo, monospace; font-size: 10.5px; word-break: break-all; }
  footer { margin-top: 18px; font-size: 11px; color: #5a6b7b; }
  @media print { body { margin: 0; } .noprint { display: none; } }
</style></head><body>
<h1>${esc(reg.header.type.replace(/_/g, ' '))}</h1>
<div class="sub">${esc(reg.header.employerName)} — ${esc(reg.header.siteName)},
  ${esc(reg.header.district)}, ${esc(reg.header.state)}</div>
<dl>
  <dt>Period</dt><dd>${esc(reg.header.period)}</dd>
  <dt>Entries</dt><dd>${reg.header.rowCount}</dd>
  <dt>Generated</dt><dd>${esc(reg.header.generatedAt)}</dd>
  <dt>Statutory basis</dt><dd>${reg.header.statutoryBasis.map(esc).join('<br>')}</dd>
  <dt>Content hash</dt><dd class="hash">${esc(reg.header.contentHash)}</dd>
</dl>
${warnings}
<table>
  <thead><tr>${reg.columns.map((c) => `<th>${esc(c.label)}</th>`).join('')}</tr></thead>
  <tbody>${reg.rows.map((r) =>
    `<tr>${reg.columns.map((c) => `<td>${esc(r[c.key])}</td>`).join('')}</tr>`).join('')}
  </tbody>
</table>
<footer>Generated from the wage ledger by Shramik Setu OS. The content hash
above identifies this exact data; a copy produced later can be verified
against it.</footer>
</body></html>`;
}
