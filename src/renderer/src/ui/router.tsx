/**
 * In-memory router. The renderer never changes its URL (main denies every navigation), so a
 * "location" is `{ id, params }` held in React state with a small back stack.
 *
 * The table itself lives in `src/renderer/src/routes.tsx`: a screen card adds its params type to
 * `RouteParamMap` and its entry to `ROUTES` there; nothing else changes.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { RouteParamMap } from '../routes';
import { ConfirmDialog } from './Dialog';
import { useLatest } from './ipc';
import type { IconName } from './Icon';

export type RouteId = keyof RouteParamMap;

/**
 * Where to go: `{ id: 'review' }` or `{ id: 'application', params: { jobId: 4 } }`. Params that may be
 * `undefined` are optional. `via` names the screen that sent the user here and wants them back (e.g.
 * the setup's "do it on its full screen" links, B3-A03): the shell shows a "Back to …" bar until the
 * user returns there.
 */
export type RouteLocation = {
  [K in RouteId]: (undefined extends RouteParamMap[K] ? { id: K; params?: RouteParamMap[K] } : { id: K; params: RouteParamMap[K] }) & { via?: RouteId };
}[RouteId];

export interface RouteDef<K extends RouteId> {
  id: K;
  /** Screen title (also the heading `Screen` renders). */
  title: string;
  /** Present for top-level screens: shown in the sidebar, sorted by `order`. */
  nav?: { label: string; order: number; icon?: IconName };
  /** The screen for this location; it remounts on every navigation. */
  render: (params: RouteParamMap[K]) => ReactNode;
}

export type RouteTable = { [K in RouteId]: RouteDef<K> };

interface RouterValue {
  location: RouteLocation;
  routes: RouteTable;
  /** Increments on every navigation (0 = initial screen). `Screen` moves focus when it is > 0. */
  navSeq: number;
  navigate: (to: RouteLocation, opts?: { replace?: boolean }) => void;
  back: () => void;
  canGoBack: boolean;
  /** The screen a `via` link came from, while the user has not gone back to it (B3-A03). */
  returnTo: RouteId | null;
  registerGuard: (guard: Guard) => () => void;
}

interface Guard {
  active: () => boolean;
  message: () => string;
}

const RouterContext = createContext<RouterValue | null>(null);

export function RouterProvider({ routes, initial, children }: { routes: RouteTable; initial: RouteLocation; children: ReactNode }) {
  const [stack, setStack] = useState<RouteLocation[]>([initial]);
  const [navSeq, setNavSeq] = useState(0);
  const guards = useRef(new Set<Guard>());
  const [pending, setPending] = useState<{ apply: () => void; message: string } | null>(null);

  const guarded = useCallback((apply: () => void) => {
    const blocking = [...guards.current].find((g) => g.active());
    if (blocking) setPending({ apply, message: blocking.message() });
    else apply();
  }, []);

  // B3-A03: a `via` link sets where to come back to; arriving on that screen (any way) clears it.
  const [returnTo, setReturnTo] = useState<RouteId | null>(initial.via ?? null);
  const stackRef = useLatest(stack);
  const arrive = useCallback((to: RouteLocation | undefined) => {
    if (!to) return;
    setReturnTo((cur) => (to.via !== undefined && to.via !== to.id ? to.via : to.id === cur ? null : cur));
  }, []);

  const navigate = useCallback(
    (to: RouteLocation, opts: { replace?: boolean } = {}) =>
      guarded(() => {
        setStack((s) => (opts.replace ? [...s.slice(0, -1), to] : [...s.slice(-29), to]));
        setNavSeq((n) => n + 1);
        arrive(to);
      }),
    [guarded, arrive],
  );
  const back = useCallback(
    () =>
      guarded(() => {
        const s = stackRef.current;
        if (s.length > 1) arrive(s[s.length - 2]);
        setStack((x) => (x.length > 1 ? x.slice(0, -1) : x));
        setNavSeq((n) => n + 1);
      }),
    [guarded, arrive, stackRef],
  );
  const registerGuard = useCallback((g: Guard) => {
    guards.current.add(g);
    return () => {
      guards.current.delete(g);
    };
  }, []);

  // Closing or reloading the window with unsaved edits (B3-A12): the renderer blocks the unload and
  // main asks the user ("Leave without saving?", modal to the window) whether to close anyway.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (![...guards.current].some((g) => g.active())) return;
      e.preventDefault();
      // Chromium / Electron treat a non-empty returnValue as "blocked".
      e.returnValue = 'unsaved';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  const location = stack[stack.length - 1] ?? initial;
  const value = useMemo<RouterValue>(
    () => ({ location, routes, navSeq, navigate, back, canGoBack: stack.length > 1, returnTo, registerGuard }),
    [location, routes, navSeq, navigate, back, stack.length, returnTo, registerGuard],
  );

  return (
    <RouterContext.Provider value={value}>
      {children}
      <ConfirmDialog
        open={pending !== null}
        title="Leave without saving?"
        confirmLabel="Leave and discard changes"
        cancelLabel="Stay on this screen"
        confirmVariant="danger"
        onCancel={() => setPending(null)}
        onConfirm={() => {
          const p = pending;
          setPending(null);
          p?.apply();
        }}
      >
        <p>{pending?.message}</p>
      </ConfirmDialog>
    </RouterContext.Provider>
  );
}

function useRouterValue(): RouterValue {
  const ctx = useContext(RouterContext);
  if (!ctx) throw new Error('useRouter must be used inside <RouterProvider>');
  return ctx;
}

/** `{ location, navigate, back, canGoBack, returnTo }`. */
export function useRouter() {
  const { location, navigate, back, canGoBack, routes, navSeq, returnTo } = useRouterValue();
  return { location, navigate, back, canGoBack, routes, navSeq, returnTo };
}

/**
 * Blocks navigation while `active` (unsaved changes): the router asks "Leave without saving?" first.
 * Closing the window also asks (B3-A12): the router blocks `beforeunload` and main shows the prompt.
 */
export function useNavigationGuard(active: boolean, message = 'You have changes on this screen that are not saved yet.'): void {
  const { registerGuard } = useRouterValue();
  const state = useLatest({ active, message });
  useEffect(() => registerGuard({ active: () => state.current.active, message: () => state.current.message }), [registerGuard, state]);
}

/** Renders the current location's screen (remounted per navigation). */
export function RouteOutlet() {
  const { location, routes, navSeq } = useRouterValue();
  const def = routes[location.id] as RouteDef<RouteId>;
  return <div key={`${location.id}:${navSeq}`} className="route">{def.render(location.params)}</div>;
}

/** The top-level screens, in sidebar order. */
export function navRoutes(routes: RouteTable): RouteDef<RouteId>[] {
  return (Object.values(routes) as RouteDef<RouteId>[]).filter((r) => r.nav).sort((a, b) => a.nav!.order - b.nav!.order);
}
