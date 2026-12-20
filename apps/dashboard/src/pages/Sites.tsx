import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { headcount, listSites, type Headcount, type SiteRow } from '../api/client';

/**
 * Sites overview.
 *
 * Answers the question a principal employer currently cannot answer at all:
 * how many people are on my site right now, and are they supposed to be.
 */
export function Sites() {
  const [sites, setSites] = useState<SiteRow[]>([]);
  const [counts, setCounts] = useState<Record<string, Headcount>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      try {
        const rows = await listSites();
        setSites(rows);
        // Headcounts load in parallel; one slow site should not hold up the page.
        const results = await Promise.allSettled(rows.map((s) => headcount(s.id)));
        const map: Record<string, Headcount> = {};
        results.forEach((r, i) => {
          if (r.status === 'fulfilled') map[rows[i]!.id] = r.value;
        });
        setCounts(map);
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Could not load sites');
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  if (loading) return <div className="empty">Loading…</div>;

  return (
    <>
      <div className="page-head">
        <h2>Sites</h2>
        <p>Who is on site today, and what needs attention.</p>
      </div>

      {error && <div className="err-box">{error}</div>}

      {sites.length === 0 ? (
        <div className="card empty">
          <strong>No sites yet.</strong>
          <div style={{ marginTop: 6 }}>
            Sites are created by your employer administrator.
          </div>
        </div>
      ) : (
        <div className="cards">
          {sites.map((site) => {
            const c = counts[site.id];
            return (
              <div className="card" key={site.id}>
                <h3>{site.name}</h3>
                <div className="sub">
                  {site.district}, {site.state} · wages by day {site.wageDueDay}
                </div>

                <div className="stat-row">
                  <div className="stat">
                    <div className="n">{c?.presentToday ?? '—'}</div>
                    <div className="l">present today</div>
                  </div>
                  <div className="stat">
                    <div className="n">{c?.deployedCount ?? site.activeWorkers}</div>
                    <div className="l">deployed</div>
                  </div>
                  <div className={`stat ${c && c.flaggedToday > 0 ? 'warn' : ''}`}>
                    <div className="n">{c?.flaggedToday ?? 0}</div>
                    <div className="l">flagged</div>
                  </div>
                </div>

                {/* Missing induction is a statutory gap and the first document
                    anyone asks for after an accident, so it is surfaced here
                    rather than buried in a report. */}
                {c && c.inductionPending > 0 && (
                  <div className="warn-box" style={{ marginTop: 12, marginBottom: 0 }}>
                    {c.inductionPending} worker{c.inductionPending === 1 ? '' : 's'} with
                    no recorded induction.
                  </div>
                )}

                <div style={{ marginTop: 14, display: 'flex', gap: 8 }}>
                  <Link to={`/registers?siteId=${site.id}`}>
                    <button className="sm">Registers</button>
                  </Link>
                  <Link to={`/flagged?siteId=${site.id}`}>
                    <button className="sm">Review flags</button>
                  </Link>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </>
  );
}
