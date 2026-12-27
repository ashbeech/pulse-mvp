// Concept: the authentication gate. Nothing that reads fleet data mounts until there is a user,
// and the live connection belongs to the signed-in shell, so signing out closes it.
import type { CurrentUser } from '@pulse/contracts';
import { useCurrentUser, useLogout, useSwitchOrganisation } from './api/queries.ts';
import { AlertsPage } from './features/alerts/AlertsPage.tsx';
import { LabPage } from './features/lab/LabPage.tsx';
import { LoginPage } from './features/auth/LoginPage.tsx';
import { FleetPage } from './features/fleet/FleetPage.tsx';
import { MachinePage } from './features/machine/MachinePage.tsx';
import { useLiveFeed } from './live/use-live-feed.ts';
import { Brand } from './ui/Brand.tsx';
import { ConnectionPill, DegradedBanner } from './ui/ConnectionStatus.tsx';
import { linkTo, navigate, usePath } from './ui/router.ts';

export function App() {
  const user = useCurrentUser();
  if (user.isPending) return null;
  if (user.isError) {
    return (
      <main className="login">
        <div className="card login-card">
          <Brand />
          <p role="alert">{user.error.message}.</p>
          <button type="button" className="button-primary" onClick={() => void user.refetch()}>Try again</button>
        </div>
      </main>
    );
  }
  return user.data ? <Shell user={user.data} /> : <LoginPage />;
}

function Shell({ user }: { user: CurrentUser }) {
  useLiveFeed(`${user.id}:${user.organisation.id}`);
  const switchOrganisation = useSwitchOrganisation();
  const path = usePath();
  const logout = useLogout();
  const pages = [{ path: '/', label: 'Fleet' }, { path: '/alerts', label: 'Alerts' }, ...(user.isOperator ? [{ path: '/lab', label: 'Engineering Lab' }] : [])];
  return (
    <div className="shell">
      <header className="topbar">
        <Brand />
        <nav aria-label="Main">
          {pages.map((page) => (
            <a key={page.path} {...linkTo(page.path)} aria-current={path === page.path ? 'page' : undefined}>{page.label}</a>
          ))}
        </nav>
        <ConnectionPill />
        <span className="account">
          {user.organisations.length > 1 ? (
            <select aria-label="Organisation" value={user.organisation.id} disabled={switchOrganisation.isPending}
              onChange={(event) => switchOrganisation.mutate(event.target.value, { onSuccess: () => navigate('/') })}>
              {user.organisations.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          ) : <strong>{user.organisation.name}</strong>}
          <span className="muted">{user.email}</span>
        </span>
        <button type="button" className="text-button" onClick={() => logout.mutate()}>Sign out</button>
      </header>
      <DegradedBanner />
      <Page path={path} user={user} />
    </div>
  );
}

function Page({ path, user }: { path: string; user: CurrentUser }) {
  if (path === '/') return <FleetPage />;
  if (path === '/alerts') return <AlertsPage />;
  // Hides the page from others. The Lab service itself checks for an operator on every request.
  if (path === '/lab' && user.isOperator) return <LabPage />;
  const machineId = /^\/machines\/([0-9a-f-]{36})$/.exec(path)?.[1];
  if (machineId) return <MachinePage key={machineId} machineId={machineId} />;
  return <main className="page"><p className="empty">There is no page here. <a {...linkTo('/')}>Go to the fleet</a></p></main>;
}
