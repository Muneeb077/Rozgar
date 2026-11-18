/**
 * The shell: sidebar navigation (from the route table), the global notice bar, the current screen,
 * toasts. Keyboard: a skip link to the screen, Tab through the sidebar, Ctrl/Cmd + 1–5 jumps to a
 * top-level screen; focus moves to the new screen's title after every navigation.
 */
import { useEffect } from 'react';
import { ROUTES } from './routes';
import { PendingConfirmationsProvider, usePendingConfirmations } from './screens/applications/pending';
import { Button, Icon, navRoutes, NoticeBar, RouteOutlet, RouterProvider, ToastProvider, useRouter, type RouteId, type RouteLocation, type RouteTable } from './ui';

/** Sidebar order (kept for tests and the shortcut list). */
export const NAV_ITEMS = navRoutes(ROUTES).map((r) => r.nav!.label);

export function App({ routes = ROUTES, initial = { id: 'review' } }: { routes?: RouteTable; initial?: RouteLocation }) {
  return (
    <ToastProvider>
      <RouterProvider routes={routes} initial={initial}>
        <PendingConfirmationsProvider>
          <Shell />
        </PendingConfirmationsProvider>
      </RouterProvider>
    </ToastProvider>
  );
}

const isMac = typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform);

function Shell() {
  const { location, navigate, routes, returnTo } = useRouter();
  const pending = usePendingConfirmations();
  const top = navRoutes(routes);
  // The application screen belongs to "Applications" in the sidebar.
  const activeTop: RouteId = location.id === 'application' ? 'applications' : location.id;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(isMac ? e.metaKey : e.ctrlKey) || e.altKey || e.shiftKey) return;
      const n = Number(e.key);
      const target = Number.isInteger(n) && n >= 1 ? top[n - 1] : undefined;
      if (!target) return;
      e.preventDefault();
      navigate({ id: target.id } as RouteLocation);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [top, navigate]);

  return (
    <div className="shell" data-testid="app-shell">
      <a className="skip-link" href="#main" onClick={(e) => {
        e.preventDefault();
        document.getElementById('screen-title')?.focus();
      }}>
        Skip to screen
      </a>
      <aside className="sidebar">
        <div className="brand">
          <h1 className="brand-name">Rozgar</h1>
          <span className="brand-urdu" aria-hidden="true" lang="ur">
            روزگار
          </span>
        </div>
        <nav aria-label="Main">
          <ul className="nav">
            {top.map((r, i) => {
              const current = r.id === activeTop;
              const count = r.id === 'applications' ? pending.items.length : 0;
              return (
                <li key={r.id}>
                  <button
                    type="button"
                    className="nav-item"
                    aria-current={current ? 'page' : undefined}
                    aria-keyshortcuts={`${isMac ? 'Meta' : 'Control'}+${i + 1}`}
                    onClick={() => navigate({ id: r.id } as RouteLocation)}
                  >
                    {r.nav?.icon ? <Icon name={r.nav.icon} size={16} /> : null}
                    <span className="nav-label">{r.nav!.label}</span>
                    {count > 0 ? (
                      <span className="nav-count" title={`${count} waiting for your answer`}>
                        {count}
                        <span className="visually-hidden"> waiting for your answer</span>
                      </span>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>
        <p className="sidebar-foot">Rozgar fills forms and writes drafts. You always press Submit and Send yourself.</p>
      </aside>
      <div className="main-col">
        <NoticeBar />
        {returnTo !== null && returnTo !== location.id ? (
          <ReturnBar to={returnTo} title={routes[returnTo].title} onBack={() => navigate({ id: returnTo } as RouteLocation)} />
        ) : null}
        <main id="main" className="content" aria-labelledby="screen-title">
          <RouteOutlet />
        </main>
      </div>
    </div>
  );
}

/**
 * B3-A03: after a link that wants the user back (the setup's "do it on its full screen" links), a bar
 * above the screen leads back there; the setup reopens at the step the user left.
 */
function ReturnBar({ to, title, onBack }: { to: RouteId; title: string; onBack: () => void }) {
  const setup = to === 'onboarding';
  return (
    <section className="return-bar" aria-label={setup ? 'Setup not finished' : `Back to ${title}`} data-testid="return-bar">
      <Icon name={setup ? 'flag' : 'chevronLeft'} size={16} />
      <p>{setup ? 'The setup is not finished. It opens again at the step you left.' : `You came here from ${title}.`}</p>
      <Button size="sm" icon="chevronLeft" onClick={onBack} data-testid="return-back">
        {setup ? 'Back to setup' : `Back to ${title}`}
      </Button>
    </section>
  );
}
