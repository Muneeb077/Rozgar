/**
 * API keys & connections: one card per service. Keys are write-only: the screen shows "Saved" or
 * "Not set", never a value. A key is typed into an uncontrolled password field (React never mirrors
 * it into an attribute) that is emptied right after the call, whether it worked or not.
 *
 * Replacing or removing a saved key and connecting or disconnecting Gmail are confirmed by the OS in
 * main (Touch ID / password); a cancelled prompt comes back as main's "could not confirm" error.
 */
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { SecretName, SecretTestResult, SettingsView } from '../../../../shared/contracts';
import {
  Badge,
  Button,
  call,
  ConfirmDialog,
  ErrorState,
  Field,
  formatDate,
  formatDateTime,
  GOOGLE_THIRD_PARTY_ACCESS_URL,
  Icon,
  openExternal,
  Spinner,
  UiError,
  useAction,
  useIpc,
  useToast,
} from '../../ui';
import { GMAIL_SECRETS, KEY_SERVICES, reauthHint, SECRET_LABELS, type KeyService } from './model';
import { Group } from './parts';

type Configured = Partial<Record<SecretName, boolean>>;
type LastUsed = Partial<Record<SecretName, string | null>>;

export interface KeysPanelProps {
  configured: Configured;
  /** M4-1 (B3-05): when each key was last used for a request or passed a test. */
  lastUsed?: LastUsed;
  onSecret: (name: SecretName, configured: boolean) => void;
  onGmail: (gmail: SettingsView['status']['gmail']) => void;
}

export function KeysPanel({ configured, lastUsed = {}, onSecret, onGmail }: KeysPanelProps) {
  return (
    <div className="settings-stack">
      <p className="settings-lede">
        <Icon name="lock" size={14} /> Keys are stored in your system keychain, encrypted. Rozgar never shows a saved key again: to change one,
        replace it. Replacing or removing a saved key asks you to confirm it is you.
      </p>
      <div className="settings-cards">
        {KEY_SERVICES.map((s) => (
          <ServiceCard key={s.id} service={s} configured={configured} lastUsed={lastUsed} onSecret={onSecret} />
        ))}
      </div>
      <GmailCard configured={configured} lastUsed={lastUsed} onSecret={onSecret} onGmail={onGmail} />
    </div>
  );
}

/** "Last used …" for a saved key (M4-1, B3-05); the time only, never anything about the value. */
function LastUsedLine({ names, configured, lastUsed, testId }: { names: readonly SecretName[]; configured: Configured; lastUsed: LastUsed; testId: string }) {
  if (!names.some((n) => configured[n])) return null;
  const times = names.map((n) => lastUsed[n] ?? null).filter((t): t is string => t !== null);
  const latest = times.sort().at(-1) ?? null;
  return (
    <p className="settings-muted key-last-used" data-testid={testId}>
      {latest ? `Last used ${formatDateTime(latest)}` : 'Not used yet'}
    </p>
  );
}

function ServiceCard({ service, configured, lastUsed, onSecret }: { service: KeyService; configured: Configured; lastUsed: LastUsed; onSecret: KeysPanelProps['onSecret'] }) {
  const [result, setResult] = useState<SecretTestResult | null>(null);
  const allSaved = service.secrets.every((n) => configured[n]);
  const test = useAction(async () => {
    setResult(null);
    setResult(await call('secrets.test', { name: service.secrets[0]! }));
  });
  return (
    <section className="key-card" aria-labelledby={`key-${service.id}`} data-testid={`key-card-${service.id}`}>
      <header className="key-card-head">
        <h3 className="key-card-title" id={`key-${service.id}`}>
          {service.title}
        </h3>
        <p className="key-card-what">{service.what}</p>
      </header>
      <ul className="key-rows">
        {service.secrets.map((name) => (
          <SecretRow key={name} name={name} configured={configured[name] === true} onSecret={onSecret} onChanged={() => setResult(null)} />
        ))}
      </ul>
      <LastUsedLine names={service.secrets} configured={configured} lastUsed={lastUsed} testId={`key-last-used-${service.id}`} />
      {service.testable ? (
        <div className="key-test">
          <Button size="sm" icon="refresh" onClick={() => void test.run()} busy={test.pending} disabled={!allSaved}>
            Test connection
          </Button>
          <div className="key-test-result" role="status" aria-live="polite">
            {!allSaved ? (
              <span className="settings-muted">Save {service.secrets.length > 1 ? 'both values' : 'the key'} to test it.</span>
            ) : test.pending ? (
              <span className="settings-muted">Checking with {service.title}…</span>
            ) : result ? (
              <>
                <Badge tone={result.ok ? 'good' : 'danger'} icon={result.ok ? 'check' : 'x'}>
                  {result.ok ? 'Works' : 'Did not work'}
                </Badge>{' '}
                {result.message} <span className="settings-muted">Checked {formatDateTime(result.checkedAt)}.</span>
              </>
            ) : test.error ? (
              <span className="settings-error">
                <Icon name="alert" size={13} /> {test.error.message}
              </span>
            ) : (
              <span className="settings-muted">Not tested yet.</span>
            )}
          </div>
        </div>
      ) : null}
    </section>
  );
}

/** One write-only secret: Saved / Not set, Add / Replace / Remove. */
export function SecretRow({ name, configured, onSecret, onChanged }: { name: SecretName; configured: boolean; onSecret: KeysPanelProps['onSecret']; onChanged?: () => void }) {
  const toast = useToast();
  const label = SECRET_LABELS[name];
  const input = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLSpanElement>(null);
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  /** Set when the editor closes: focus goes back to the Add / Replace button. */
  const focusBack = useRef(false);

  useEffect(() => {
    if (editing) {
      input.current?.focus();
    } else if (focusBack.current) {
      focusBack.current = false;
      opener.current?.querySelector('button')?.focus();
    }
  }, [editing]);
  const setFocusBack = (v: boolean) => {
    focusBack.current = v;
  };

  const clearInput = () => {
    if (input.current) input.current.value = '';
  };

  const save = useAction(async () => {
    const value = (input.current?.value ?? '').trim();
    clearInput();
    if (value === '') throw new UiError('INVALID_INPUT', `Paste the ${label} first.`);
    const r = await call('secrets.set', { name, value });
    onSecret(name, r.configured);
    onChanged?.();
    setEditing(false);
    setFocusBack(true);
    toast({ tone: 'success', message: `${label} ${configured ? 'replaced' : 'saved'}.` });
  });

  const remove = useAction(async () => {
    const r = await call('secrets.clear', { name });
    onSecret(name, r.configured);
    onChanged?.();
    setRemoving(false);
    toast({ tone: 'success', message: `${label} removed.` });
  }, { onError: () => setRemoving(false) });

  const cancel = () => {
    clearInput();
    save.reset();
    setEditing(false);
    setFocusBack(true);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void save.run();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancel();
    }
  };

  return (
    <li className="key-row" data-testid={`secret-${name}`}>
      <div className="key-row-main">
        <span className="key-row-label">{label}</span>
        {configured ? (
          <Badge tone="good" icon="check">
            Saved
          </Badge>
        ) : (
          <Badge tone="neutral" icon="minus">
            Not set
          </Badge>
        )}
        <span className="key-row-actions" ref={opener}>
          {!editing ? (
            <Button
              size="sm"
              variant={configured ? 'ghost' : 'secondary'}
              onClick={() => {
                save.reset();
                remove.reset();
                setEditing(true);
              }}
              aria-label={`${configured ? 'Replace' : 'Add'} ${label}`}
            >
              {configured ? 'Replace' : 'Add'}
            </Button>
          ) : null}
          {configured && !editing ? (
            <Button size="sm" variant="ghost" onClick={() => setRemoving(true)} aria-label={`Remove ${label}`}>
              Remove
            </Button>
          ) : null}
        </span>
      </div>
      {editing ? (
        <div className="key-editor">
          <Field
            label={configured ? `New ${label}` : label}
            hint={configured ? `Replaces the saved key. ${reauthHint()}` : 'Paste it here. It is saved to your keychain and not shown again.'}
            error={save.error?.message}
          >
            {(p) => (
              <input
                {...p}
                ref={input}
                className="input key-input"
                type="password"
                autoComplete="off"
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                maxLength={4096}
                onKeyDown={onKeyDown}
              />
            )}
          </Field>
          <div className="key-editor-actions">
            <Button size="sm" onClick={cancel} disabled={save.pending}>
              Cancel
            </Button>
            <Button size="sm" variant="primary" icon="lock" onClick={() => void save.run()} busy={save.pending}>
              {configured ? 'Replace key' : 'Save key'}
            </Button>
          </div>
        </div>
      ) : null}
      {remove.error ? (
        <p className="settings-error" role="alert">
          <Icon name="alert" size={13} /> {remove.error.message}
        </p>
      ) : null}
      <ConfirmDialog
        open={removing}
        title={`Remove the ${label}?`}
        confirmLabel="Remove key"
        confirmVariant="danger"
        busy={remove.pending}
        onConfirm={() => void remove.run()}
        onCancel={() => setRemoving(false)}
      >
        <p>Rozgar deletes it from your keychain. Anything that needs it stops working until you add a key again.</p>
        <p className="settings-reauth">
          <Icon name="lock" size={14} /> {reauthHint()}
        </p>
      </ConfirmDialog>
    </li>
  );
}

// ---------------------------------------------------------------------------------------------
// Gmail
// ---------------------------------------------------------------------------------------------

function GmailCard({ configured, lastUsed, onSecret, onGmail }: { configured: Configured; lastUsed: LastUsed; onSecret: KeysPanelProps['onSecret']; onGmail: KeysPanelProps['onGmail'] }) {
  const toast = useToast();
  const status = useIpc(() => call('gmail.status'), []);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  /** B3-01: the last disconnect's revoke result (false = Google did not confirm). */
  const [revoked, setRevoked] = useState<boolean | null>(null);
  const clientReady = GMAIL_SECRETS.every((n) => configured[n]);
  const s = status.data;

  const connect = useAction(async () => {
    setRevoked(null);
    const r = await call('gmail.connect');
    onGmail({ connected: r.connected, email: r.email });
    status.reload();
    toast({ tone: 'success', message: r.email ? `Gmail connected: ${r.email}.` : 'Gmail connected.' });
  });
  const disconnect = useAction(async () => {
    const r = await call('gmail.disconnect');
    setConfirmDisconnect(false);
    setRevoked(r.revoked);
    onGmail({ connected: false, email: null });
    status.reload();
    if (r.revoked) toast({ tone: 'success', message: 'Gmail disconnected. Google confirmed Rozgar no longer has access.' });
  }, { onError: () => setConfirmDisconnect(false) });

  const openGoogle = useAction(async () => {
    if (!(await openExternal(GOOGLE_THIRD_PARTY_ACCESS_URL))) toast('The Google account page was not opened.');
  }, { onError: (e) => toast({ tone: 'error', message: e.message }) });

  return (
    <Group
      title="Gmail"
      description="For jobs that ask you to apply by email, Rozgar writes a draft in your Gmail. Rozgar only ever creates drafts; you review and send each one yourself. Google's permission screen calls this permission “Manage drafts and send emails” (the narrowest one that allows drafts); Rozgar never sends."
      testId="gmail-card"
    >
      <div className="key-card key-card-wide">
        <ul className="key-rows">
          {GMAIL_SECRETS.map((name) => (
            <SecretRow key={name} name={name} configured={configured[name] === true} onSecret={onSecret} />
          ))}
        </ul>
        <LastUsedLine names={GMAIL_SECRETS} configured={configured} lastUsed={lastUsed} testId="key-last-used-gmail" />
        <p className="settings-muted key-card-note">
          Use your own Google Cloud "Desktop app" OAuth client (see docs/setup/GMAIL.md). Connecting is how these are tested.
        </p>
        <div className="gmail-status" data-testid="gmail-status" role="status" aria-live="polite">
          {status.status === 'loading' ? (
            <Spinner label="Checking Gmail" />
          ) : status.error && !s ? (
            <ErrorState error={status.error} onRetry={status.reload} title="Gmail status did not load" />
          ) : connect.pending ? (
            <p>
              <Spinner size={14} label={null} /> Finish signing in to Google in your browser. Rozgar waits here.
            </p>
          ) : s?.connected && s.reconnectNeeded ? (
            <p>
              <Badge tone="waiting" icon="clock">
                Needs reconnecting
              </Badge>{' '}
              {s.email ?? 'Your account'}: Google ended this sign-in (apps in testing are signed out after 7 days). Connect again to keep
              making drafts.
            </p>
          ) : s?.connected ? (
            <p>
              <Badge tone="good" icon="check">
                Connected
              </Badge>{' '}
              {s.email ?? 'Gmail'}
              {s.connectedAt ? <span className="settings-muted"> since {formatDate(s.connectedAt)}</span> : null}. Rozgar only creates drafts;
              it never sends.
            </p>
          ) : (
            <p>
              <Badge tone="neutral" icon="minus">
                Not connected
              </Badge>{' '}
              {clientReady ? 'Connect to let Rozgar write email drafts.' : 'Add the client ID and secret above first.'}
            </p>
          )}
        </div>

        {revoked === false ? (
          <div className="settings-callout tone-callout-warn" role="alert" data-testid="gmail-not-revoked">
            <Icon name="alert" size={16} />
            <div>
              <p>
                <strong>Disconnected on this computer, but Google didn't confirm revoking Rozgar's access.</strong> Remove Rozgar yourself in
                your Google Account, under Security, Third-party access.
              </p>
              <div className="settings-callout-actions">
                <Button size="sm" icon="external" onClick={() => void openGoogle.run()} busy={openGoogle.pending}>
                  Open Google account access
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setRevoked(null)}>
                  Done
                </Button>
              </div>
            </div>
          </div>
        ) : revoked === true ? (
          <p className="settings-ok" data-testid="gmail-revoked">
            <Icon name="check" size={14} /> Disconnected. Google confirmed Rozgar no longer has access.
          </p>
        ) : null}

        {connect.error ? <ErrorState error={connect.error} title="Gmail is not connected" /> : null}
        {disconnect.error ? <ErrorState error={disconnect.error} title="Gmail is still connected" /> : null}

        <div className="key-test">
          {!s?.connected || s.reconnectNeeded ? (
            <Button variant="primary" icon="lock" onClick={() => void connect.run()} busy={connect.pending} disabled={!clientReady}>
              {s?.connected ? 'Connect again' : 'Connect Gmail'}
            </Button>
          ) : null}
          {s?.connected ? (
            <Button onClick={() => setConfirmDisconnect(true)} disabled={connect.pending}>
              Disconnect Gmail
            </Button>
          ) : null}
          {clientReady && !connect.pending ? (
            <span className="settings-muted">
              {reauthHint()} {!s?.connected || s.reconnectNeeded ? 'Then your browser opens Google’s sign-in page.' : ''}
            </span>
          ) : null}
        </div>
      </div>

      <ConfirmDialog
        open={confirmDisconnect}
        title="Disconnect Gmail?"
        confirmLabel="Disconnect"
        confirmVariant="danger"
        busy={disconnect.pending}
        onConfirm={() => void disconnect.run()}
        onCancel={() => setConfirmDisconnect(false)}
      >
        <p>Rozgar deletes its Gmail sign-in from this computer and asks Google to revoke its access. Drafts already in Gmail stay there.</p>
        <p className="settings-reauth">
          <Icon name="lock" size={14} /> {reauthHint()}
        </p>
      </ConfirmDialog>
    </Group>
  );
}
