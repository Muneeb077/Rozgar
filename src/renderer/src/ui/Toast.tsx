/**
 * Toasts: short confirmations ("Skipped …") and non-blocking errors. One polite live region (errors
 * use an assertive one), newest last, auto-dismiss after `durationMs` (errors stay until dismissed).
 */
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { Icon } from './Icon';

export type ToastTone = 'info' | 'success' | 'error';

export interface ToastInput {
  message: string;
  tone?: ToastTone;
  /** Default 5 s; errors default to sticky (0). */
  durationMs?: number;
}

interface ToastItem extends Required<ToastInput> {
  id: number;
}

type ToastFn = (t: ToastInput | string) => void;

const ToastContext = createContext<ToastFn | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const seq = useRef(0);

  const dismiss = useCallback((id: number) => setItems((all) => all.filter((t) => t.id !== id)), []);
  const toast = useCallback<ToastFn>(
    (input) => {
      const t = typeof input === 'string' ? { message: input } : input;
      const tone = t.tone ?? 'info';
      const item: ToastItem = { id: ++seq.current, message: t.message, tone, durationMs: t.durationMs ?? (tone === 'error' ? 0 : 5000) };
      setItems((all) => [...all.slice(-4), item]);
      if (item.durationMs > 0) setTimeout(() => dismiss(item.id), item.durationMs);
    },
    [dismiss],
  );

  const polite = items.filter((t) => t.tone !== 'error');
  const urgent = items.filter((t) => t.tone === 'error');
  const render = (t: ToastItem) => (
    <div key={t.id} className={`toast toast-${t.tone}`}>
      <Icon name={t.tone === 'error' ? 'alert' : t.tone === 'success' ? 'check' : 'info'} size={16} />
      <p>{t.message}</p>
      <button type="button" className="toast-close" onClick={() => dismiss(t.id)} aria-label="Dismiss message">
        <Icon name="x" size={14} />
      </button>
    </div>
  );

  return (
    <ToastContext.Provider value={toast}>
      {children}
      <div className="toasts">
        <div role="status" aria-live="polite" className="toast-stack">
          {polite.map(render)}
        </div>
        <div role="alert" aria-live="assertive" className="toast-stack">
          {urgent.map(render)}
        </div>
      </div>
    </ToastContext.Provider>
  );
}

/** `toast('Saved')` or `toast({ message, tone: 'error' })`. Outside a provider it is a no-op. */
export function useToast(): ToastFn {
  const ctx = useContext(ToastContext);
  return useMemo(() => ctx ?? (() => undefined), [ctx]);
}
