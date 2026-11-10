import { useState } from 'react';

export const NAV_ITEMS = ['Review', 'Applications', 'Content', 'Profile', 'Settings'] as const;
export type NavItem = (typeof NAV_ITEMS)[number];

/** Placeholder shell. Screens arrive in later milestones. */
export function App() {
  const [active, setActive] = useState<NavItem>('Review');

  return (
    <div className="shell" data-testid="app-shell">
      <aside className="sidebar">
        <h1 className="brand">Rozgar</h1>
        <nav aria-label="Main">
          <ul className="nav">
            {NAV_ITEMS.map((item) => (
              <li key={item}>
                <button
                  type="button"
                  className="nav-item"
                  aria-current={item === active ? 'page' : undefined}
                  onClick={() => setActive(item)}
                >
                  {item}
                </button>
              </li>
            ))}
          </ul>
        </nav>
      </aside>
      <main className="content" aria-labelledby="screen-title">
        <h2 id="screen-title">{active}</h2>
        <p className="placeholder">Nothing here yet.</p>
      </main>
    </div>
  );
}
