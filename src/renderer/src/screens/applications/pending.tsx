/**
 * "Did you submit?" entries (`applications.pendingConfirmations`), shared by the shell (sidebar count)
 * and the applications list. There is no push channel, so the renderer polls (every 5 s and when the
 * window regains focus, which is when the user comes back from the Rozgar browser).
 */
import { createContext, useContext, useEffect, type ReactNode } from 'react';
import type { IpcOutput } from '../../../../shared/contracts/ipc';
import { call, useIpc } from '../../ui';

export type PendingConfirmation = IpcOutput<'applications.pendingConfirmations'>[number];

interface PendingValue {
  items: readonly PendingConfirmation[];
  reload: () => void;
  /** Removes one locally (after Yes / No) until the next poll confirms it. */
  drop: (applicationId: number) => void;
}

const PendingContext = createContext<PendingValue>({ items: [], reload: () => undefined, drop: () => undefined });

export const PENDING_POLL_MS = 5_000;

export function PendingConfirmationsProvider({ children }: { children: ReactNode }) {
  const pending = useIpc(() => call('applications.pendingConfirmations'), [], { pollMs: PENDING_POLL_MS });
  const { reload, setData } = pending;
  useEffect(() => {
    window.addEventListener('focus', reload);
    return () => window.removeEventListener('focus', reload);
  }, [reload]);
  const value: PendingValue = {
    items: pending.data ?? [],
    reload,
    drop: (id) => setData((all) => all?.filter((p) => p.applicationId !== id)),
  };
  return <PendingContext.Provider value={value}>{children}</PendingContext.Provider>;
}

export function usePendingConfirmations(): PendingValue {
  return useContext(PendingContext);
}
