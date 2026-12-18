/**
 * Careers-page change alerts (M5-4 §2): "Acme's careers page has new tech mentions". Each card shows
 * the company, where it is, when the change was seen and up to ten new lines as plain text (never
 * HTML). Open careers page goes through `watchlist.openPage` (main opens the stored URL); Dismiss and
 * Dismiss all clear the nav badge; "Show dismissed" brings the old ones back.
 */
import { useState } from 'react';
import type { WatchAlert, WatchAlertListResult } from '../../../../shared/contracts';
import { Badge, Button, call, Checkbox, ErrorState, formatDateTime, plural, PROVINCE_LABELS, relativeTime, Spinner, useAction, useIpc, useToast, type UiError } from '../../ui';
import { notifyWatchlistChanged, placeText, WATCH_ALERT_MAX_LINES } from './model';

export interface AlertsSectionProps {
  /** Re-reads the list when this changes (e.g. after a manual check). */
  reloadKey?: number;
  onOpenPage: (companyId: number, companyName: string) => void;
  openingId: number | null;
}

export function AlertsSection({ reloadKey = 0, onOpenPage, openingId }: AlertsSectionProps) {
  const toast = useToast();
  const [showDismissed, setShowDismissed] = useState(false);
  const [more, setMore] = useState<WatchAlert[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const alerts = useIpc(
    () => call('watchlist.alertsList', { includeDismissed: showDismissed }),
    [showDismissed, reloadKey],
  );
  const { setData, reload } = alerts;
  const onError = (e: UiError) => toast({ tone: 'error', message: e.message });

  const loadMore = useAction(async (from: string) => {
    const page = await call('watchlist.alertsList', { includeDismissed: showDismissed, cursor: from });
    setMore((m) => [...m, ...page.alerts]);
    setCursor(page.nextCursor);
  }, { onError });

  const markDismissed = (ids: ReadonlySet<number> | 'all', at: string) => {
    const hit = (a: WatchAlert) => a.dismissedAt === null && (ids === 'all' || ids.has(a.id));
    const update = (list: WatchAlert[]) => (showDismissed ? list.map((a) => (hit(a) ? { ...a, dismissedAt: at } : a)) : list.filter((a) => !hit(a)));
    setData((d: WatchAlertListResult | undefined) => d && { ...d, alerts: update(d.alerts) });
    setMore(update);
  };

  const dismiss = useAction(async (alert: WatchAlert) => {
    await call('watchlist.alertsDismiss', { ids: [alert.id] });
    markDismissed(new Set([alert.id]), new Date().toISOString());
    notifyWatchlistChanged();
  }, { onError });
  const dismissAll = useAction(async () => {
    const { dismissed } = await call('watchlist.alertsDismiss', { all: true });
    markDismissed('all', new Date().toISOString());
    notifyWatchlistChanged();
    toast({ tone: 'success', message: `Dismissed ${plural(dismissed, 'alert')}.` });
  }, { onError });

  // Before M5-3 lands (and in builds without the watcher) the channel is not there: no section.
  if (alerts.status === 'error' && (alerts.error?.code === 'NOT_IMPLEMENTED' || alerts.error?.code === 'UNAVAILABLE')) return null;

  const firstPage = alerts.data?.alerts ?? [];
  const list = [...firstPage, ...more.filter((m) => !firstPage.some((a) => a.id === m.id))];
  const nextCursor = more.length > 0 ? cursor : (alerts.data?.nextCursor ?? null);
  const unread = list.filter((a) => a.dismissedAt === null).length;

  return (
    <section className="wl-alerts" aria-labelledby="wl-alerts-title" data-testid="watch-alerts">
      <header className="wl-section-head">
        <h3 className="wl-section-title" id="wl-alerts-title">
          Careers page alerts
          {unread > 0 ? (
            <Badge tone="waiting" icon="flag">
              {unread} new
            </Badge>
          ) : null}
        </h3>
        <div className="wl-section-actions">
          <Checkbox
            label="Show dismissed"
            checked={showDismissed}
            onChange={(on) => {
              setMore([]);
              setCursor(null);
              setShowDismissed(on);
            }}
          />
          {unread > 0 ? (
            <Button size="sm" icon="check" onClick={() => void dismissAll.run()} busy={dismissAll.pending} data-testid="alerts-dismiss-all">
              Dismiss all
            </Button>
          ) : null}
        </div>
      </header>

      {alerts.status === 'loading' ? (
        <Spinner label="Loading alerts" />
      ) : alerts.status === 'error' && !alerts.data ? (
        <ErrorState error={alerts.error!} onRetry={reload} title="The alerts did not load" />
      ) : list.length === 0 ? (
        <p className="muted wl-alerts-none">{showDismissed ? 'No alerts yet.' : 'No new alerts. Rozgar tells you here when a watched careers page mentions new tech roles.'}</p>
      ) : (
        <ul className="wl-alert-list">
          {list.map((a) => (
            <li key={a.id}>
              <AlertCard
                alert={a}
                opening={openingId === a.companyId}
                dismissing={dismiss.pending}
                onOpen={() => onOpenPage(a.companyId, a.companyName)}
                onDismiss={() => void dismiss.run(a)}
              />
            </li>
          ))}
        </ul>
      )}
      {nextCursor ? (
        <Button size="sm" variant="ghost" onClick={() => void loadMore.run(nextCursor)} busy={loadMore.pending}>
          Show more alerts
        </Button>
      ) : null}
    </section>
  );
}

export function AlertCard({ alert, opening, dismissing, onOpen, onDismiss }: { alert: WatchAlert; opening: boolean; dismissing: boolean; onOpen: () => void; onDismiss: () => void }) {
  const lines = alert.lines.slice(0, WATCH_ALERT_MAX_LINES);
  const dismissed = alert.dismissedAt !== null;
  return (
    <article className={dismissed ? 'wl-alert wl-alert-dismissed' : 'wl-alert'} aria-label={`${alert.companyName}: careers page changed`} data-testid="watch-alert">
      <header className="wl-alert-head">
        <div>
          <p className="wl-alert-company">{alert.companyName}</p>
          <p className="wl-alert-where">{placeText(alert.province, alert.city, PROVINCE_LABELS)}</p>
        </div>
        {dismissed ? (
          <Badge tone="neutral" icon="check">
            Dismissed
          </Badge>
        ) : null}
      </header>
      <p className="wl-alert-when">
        Careers page changed · <time dateTime={alert.detectedAt} title={formatDateTime(alert.detectedAt)}>{relativeTime(alert.detectedAt)}</time>
      </p>
      {lines.length > 0 ? (
        <>
          <p className="visually-hidden">New lines that mention tech roles:</p>
          <ul className="wl-alert-lines">
            {lines.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </>
      ) : null}
      <div className="wl-alert-actions">
        <Button size="sm" icon="external" onClick={onOpen} busy={opening} aria-label={`Open careers page of ${alert.companyName}`}>
          Open careers page
        </Button>
        {dismissed ? null : (
          <Button size="sm" variant="ghost" icon="x" onClick={onDismiss} disabled={dismissing} aria-label={`Dismiss alert for ${alert.companyName}`}>
            Dismiss
          </Button>
        )}
      </div>
    </article>
  );
}
