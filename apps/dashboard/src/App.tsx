import { useEffect, useState } from 'react';
import {
  BrowserRouter,
  Link,
  Navigate,
  Route,
  Routes,
  useLocation,
  useSearchParams,
} from 'react-router-dom';
import { currentPrincipal, isSignedIn, listFlagged, signOut } from './api/client';
import { Login } from './pages/Login';
import { Sites } from './pages/Sites';
import { Flagged } from './pages/Flagged';
import { Registers } from './pages/Registers';
import { Contractors } from './pages/Contractors';
import { Grievances } from './pages/Grievances';
import { Welfare } from './pages/Welfare';
import { Users } from './pages/Users';
import { Lending } from './pages/Lending';
import { StateView } from './pages/StateView';

function FlaggedRoute() {
  const [params] = useSearchParams();
  return <Flagged siteId={params.get('siteId') ?? undefined} />;
}

function Shell({ onSignOut }: { onSignOut: () => void }) {
  const location = useLocation();
  const principal = currentPrincipal();
  const [pending, setPending] = useState(0);

  // The unreviewed count sits in the nav because a review queue nobody opens
  // is the same as no review queue at all.
  // A state labour department sees one aggregate page and nothing else: the
  // tenant pages would all be empty for it, which reads as a broken product.
  const isState = ['STATE_LABOUR_DESTINATION', 'STATE_LABOUR_SOURCE']
    .includes(principal?.role ?? '');

  useEffect(() => {
    if (isState) return;
    void listFlagged({ limit: 1 })
      .then((r) => setPending(r.unreviewedTotal))
      .catch(() => undefined);
  }, [location.pathname, isState]);

  // The nav mirrors what the server will actually permit. Showing a link that
  // reliably 403s teaches people the product is broken.
  const canAdminister = ['PLATFORM_ADMIN', 'EMPLOYER_ADMIN', 'CONTRACTOR_ADMIN']
    .includes(principal?.role ?? '');

  // Lending is a platform view: the lender's book and the platform's own
  // attendance-risk scores. No employer or contractor role can open it.
  const canSeeLending = principal?.role === 'PLATFORM_ADMIN';

  const active = (path: string) =>
    location.pathname === path ? 'active' : undefined;

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <div>
            <h1>Shramik Setu</h1>
            <span>on Paytm</span>
          </div>
        </div>
        <nav className="nav">
          {isState ? (
            <Link className={active('/state')} to="/state">State view</Link>
          ) : (<>
          <Link className={active('/sites')} to="/sites">Sites</Link>
          <Link className={active('/flagged')} to="/flagged">
            Flagged
            {pending > 0 && <span className="badge">{pending}</span>}
          </Link>
          <Link className={active('/registers')} to="/registers">Registers</Link>
          <Link className={active('/contractors')} to="/contractors">Contractors</Link>
          <Link className={active('/grievances')} to="/grievances">Complaints</Link>
          <Link className={active('/welfare')} to="/welfare">Welfare</Link>
          {canSeeLending && (
            <Link className={active('/lending')} to="/lending">Lending</Link>
          )}
          {canAdminister && (
            <Link className={active('/users')} to="/users">Users</Link>
          )}
          </>)}
        </nav>
        <div className="who">
          <b>{principal?.role.replace(/_/g, ' ')}</b>
          <button className="sm" onClick={onSignOut}>Sign out</button>
        </div>
        <div className="mockline">Prototype · lender, disbursal and UPI Autopay are mock sandboxes</div>
      </aside>

      <main className="main">
        {isState ? (
          <Routes>
            <Route path="/state" element={<StateView />} />
            <Route path="*" element={<Navigate to="/state" replace />} />
          </Routes>
        ) : (
        <Routes>
          <Route path="/sites" element={<Sites />} />
          <Route path="/flagged" element={<FlaggedRoute />} />
          <Route path="/registers" element={<Registers />} />
          <Route path="/contractors" element={<Contractors />} />
          <Route path="/grievances" element={<Grievances />} />
          <Route path="/welfare" element={<Welfare />} />
          {canAdminister && <Route path="/users" element={<Users />} />}
          {canSeeLending && <Route path="/lending" element={<Lending />} />}
          <Route path="*" element={<Navigate to="/sites" replace />} />
        </Routes>
        )}
      </main>
    </div>
  );
}

export function App() {
  const [signedIn, setSignedIn] = useState(isSignedIn());

  return (
    <BrowserRouter>
      {signedIn ? (
        <Shell
          onSignOut={() => {
            void signOut().then(() => setSignedIn(false));
          }}
        />
      ) : (
        <Login onSignedIn={() => setSignedIn(true)} />
      )}
    </BrowserRouter>
  );
}
