/**
 * The shell: sidebar navigation (from the route table), the global notice bar, the current screen,
 * toasts. Keyboard: a skip link to the screen, Tab through the sidebar, Ctrl/Cmd + 1–6 jumps to a
 * top-level screen; focus moves to the new screen's title after every navigation.
 */
import { useEffect } from 'react';
import { ROUTES } from './routes';
import { PendingConfirmationsProvider, usePendingConfirmations } from './screens/applications/pending';
import { NOTICES_CHANGED_EVENT } from './ui/ipc';
import { SUMMARY_POLL_MS, WATCHLIST_CHANGED_EVENT, WATCHLIST_NOTICE_PREFIX } from './screens/watchlist/model';
import { Button, call, Icon, navRoutes, NoticeBar, RouteOutlet, RouterProvider, ToastProvider, useIpc, useRouter, type RouteDef, type RouteId, type RouteLocation, type RouteTable } from './ui';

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

/**
 * M5-4: screens added after the first five take the next shortcut numbers, so Ctrl/Cmd + 1–5 keep
 * opening the screens they always did (Watchlist sits second in the sidebar but is Ctrl/Cmd + 6).
 */
const SHORTCUT_LAST: ReadonlySet<RouteId> = new Set<RouteId>(['watchlist']);
export function shortcutRoutes(top: readonly RouteDef<RouteId>[]): RouteDef<RouteId>[] {
  return [...top.filter((r) => !SHORTCUT_LAST.has(r.id)), ...top.filter((r) => SHORTCUT_LAST.has(r.id))];
}

/** M5-4: unread careers-page alerts for the Watchlist badge (0 while the watcher is not there). */
function useWatchlistUnread(): number {
  const summary = useIpc(() => call('watchlist.summary'), [], { pollMs: SUMMARY_POLL_MS });
  const { reload } = summary;
  useEffect(() => {
    // Also when the window regains focus and when the notice bar re-reads (a watcher run ended).
    const events = [WATCHLIST_CHANGED_EVENT, NOTICES_CHANGED_EVENT, 'focus'];
    for (const e of events) window.addEventListener(e, reload);
    return () => {
      for (const e of events) window.removeEventListener(e, reload);
    };
  }, [reload]);
  return summary.status === 'ready' ? (summary.data?.unreadAlerts ?? 0) : 0;
}

function Shell() {
  const { location, navigate, routes, returnTo } = useRouter();
  const pending = usePendingConfirmations();
  const top = navRoutes(routes);
  const shortcuts = shortcutRoutes(top);
  const unreadAlerts = useWatchlistUnread();
  // The application screen belongs to "Applications" in the sidebar.
  const activeTop: RouteId = location.id === 'application' ? 'applications' : location.id;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(isMac ? e.metaKey : e.ctrlKey) || e.altKey || e.shiftKey) return;
      const n = Number(e.key);
      const target = Number.isInteger(n) && n >= 1 ? shortcuts[n - 1] : undefined;
      if (!target) return;
      e.preventDefault();
      navigate({ id: target.id } as RouteLocation);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [shortcuts, navigate]);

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
            {top.map((r) => {
              const current = r.id === activeTop;
              const count = r.id === 'applications' ? pending.items.length : r.id === 'watchlist' ? unreadAlerts : 0;
              const countText = r.id === 'watchlist' ? 'new careers page alerts' : 'waiting for your answer';
              return (
                <li key={r.id}>
                  <button
                    type="button"
                    className="nav-item"
                    aria-current={current ? 'page' : undefined}
                    aria-keyshortcuts={`${isMac ? 'Meta' : 'Control'}+${shortcuts.indexOf(r) + 1}`}
                    onClick={() => navigate({ id: r.id } as RouteLocation)}
                  >
                    {r.nav?.icon ? <Icon name={r.nav.icon} size={16} /> : null}
                    <span className="nav-label">{r.nav!.label}</span>
                    {count > 0 ? (
                      <span className="nav-count" title={`${count} ${countText}`} data-testid={`nav-count-${r.id}`}>
                        {count}
                        <span className="visually-hidden"> {countText}</span>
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
        <NoticeBar
          actionFor={(n) => (n.id.startsWith(WATCHLIST_NOTICE_PREFIX) && location.id !== 'watchlist' ? { label: 'Open the Watchlist', run: () => navigate({ id: 'watchlist' }) } : null)}
        />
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
