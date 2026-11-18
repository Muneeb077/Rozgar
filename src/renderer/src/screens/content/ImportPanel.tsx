/**
 * Imports into the content pool: the master resume (`content.importTex`, native dialog in main) and
 * the supplementary sources (`ingest.github`, `ingest.portfolio`, `ingest.textFile`). Each result
 * shows what was found and how it merged; warnings render as plain text.
 */
import { useState, type FormEvent } from 'react';
import type { ContentItem, ImportResult, SourceRefKind } from '../../../../shared/contracts';
import { Badge, Button, call, Icon, plural, TextInput, useAction, useToast, type UiError } from '../../ui';

/** `ingest.github` username rule (mirrors the contract regex). */
export const GITHUB_USER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

/** Client-side check of the portfolio URL; main also rejects local / private hosts. */
export function portfolioUrlError(raw: string): string | null {
  const v = raw.trim();
  if (v === '') return 'Enter the address of your portfolio.';
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    return 'Enter a full address, starting with https://';
  }
  if (url.protocol !== 'https:') return 'The address must start with https://';
  if (v.length > 2048) return 'The address is too long.';
  return null;
}

export interface ImportOutcome {
  kind: SourceRefKind;
  /** What was imported, e.g. "GitHub user octocat". */
  what: string;
  result: ImportResult;
}

export function ImportSummary({ outcome, onShow, testId }: { outcome: ImportOutcome; onShow?: () => void; testId?: string }) {
  const { result } = outcome;
  const changed = result.added + result.updated;
  return (
    <div className="import-result" data-testid={testId} role="status">
      <p className="import-result-line">
        <Icon name={changed > 0 ? 'check' : 'info'} size={14} />
        <span>
          {outcome.what}: <strong>{result.added}</strong> added, <strong>{result.updated}</strong> updated,{' '}
          <strong>{result.skipped}</strong> kept as they were.
        </span>
      </p>
      {result.warnings.length > 0 ? (
        <details className="import-warnings">
          <summary>{plural(result.warnings.length, 'warning')}</summary>
          <ul>
            {result.warnings.map((w, i) => (
              <li key={i}>{w}</li>
            ))}
          </ul>
        </details>
      ) : null}
      {onShow && changed > 0 ? (
        <Button variant="ghost" size="sm" onClick={onShow}>
          Show these items
        </Button>
      ) : null}
    </div>
  );
}

interface Props {
  items: readonly ContentItem[];
  /** Reload the pool after an import. */
  onImported: (outcome: ImportOutcome) => void;
  /** Filter the pool to one source. */
  onShowSource: (kind: SourceRefKind) => void;
}

export function MasterResumeCard({ items, onImported, onShowSource }: Props) {
  const toast = useToast();
  const [last, setLast] = useState<ImportOutcome | null>(null);
  const tex = items.filter((i) => i.source.kind === 'tex');
  const file = tex[0]?.source.ref.replace(/:\d+$/, '') ?? null;
  const onError = (e: UiError) => toast({ tone: 'error', message: `The resume was not imported. ${e.message}` });
  const importTex = useAction(
    async () => {
      const result = await call('content.importTex');
      if (result === null) return;
      const outcome: ImportOutcome = { kind: 'tex', what: 'Master resume', result };
      setLast(outcome);
      onImported(outcome);
    },
    { onError },
  );
  return (
    <section className="card import-card" aria-labelledby="master-title" data-testid="master-resume">
      <header className="card-head">
        <h3 className="card-title" id="master-title">
          Master resume
        </h3>
      </header>
      {tex.length === 0 ? (
        <p className="import-lede">Import your LaTeX resume (.tex). Rozgar splits it into roles, projects, bullets and skills, and tailors from these.</p>
      ) : (
        <p className="import-lede">
          <strong>{plural(tex.length, 'item')}</strong> from <span className="import-file">{file}</span>. Import again after you change the file:
          unlocked items take the file&rsquo;s version, locked items stay as they are, nothing is deleted.
        </p>
      )}
      <div className="import-actions">
        <Button variant={tex.length === 0 ? 'primary' : 'secondary'} icon="doc" busy={importTex.pending} onClick={() => void importTex.run()}>
          {tex.length === 0 ? 'Import master resume…' : 'Import master resume again…'}
        </Button>
      </div>
      {last ? <ImportSummary outcome={last} testId="tex-result" onShow={() => onShowSource('tex')} /> : null}
    </section>
  );
}

export function SupplementaryCard({ onImported, onShowSource }: Omit<Props, 'items'>) {
  const toast = useToast();
  const [user, setUser] = useState('');
  const [userError, setUserError] = useState<string | null>(null);
  const [url, setUrl] = useState('');
  const [urlError, setUrlError] = useState<string | null>(null);
  const [last, setLast] = useState<ImportOutcome | null>(null);

  const done = (outcome: ImportOutcome) => {
    setLast(outcome);
    onImported(outcome);
  };
  const failed = (what: string) => (e: UiError) => {
    const field = e.issues[0]?.message;
    toast({ tone: 'error', message: `${what} was not imported. ${field ?? e.message}` });
  };

  const github = useAction(async (name: string) => done({ kind: 'github', what: `GitHub user ${name}`, result: await call('ingest.github', { user: name }) }), {
    onError: failed('GitHub'),
  });
  const portfolio = useAction(async (address: string) => done({ kind: 'portfolio', what: 'Portfolio', result: await call('ingest.portfolio', { url: address }) }), {
    onError: failed('The portfolio'),
  });
  const textFile = useAction(
    async () => {
      const result = await call('ingest.textFile');
      if (result !== null) done({ kind: 'textfile', what: 'Text file', result });
    },
    { onError: failed('The text file') },
  );

  const submitGithub = (e: FormEvent) => {
    e.preventDefault();
    const name = user.trim();
    const err = name === '' ? 'Enter a GitHub username.' : GITHUB_USER_RE.test(name) ? null : 'A GitHub username has letters, digits and single hyphens (up to 39 characters).';
    setUserError(err);
    if (!err) void github.run(name);
  };
  const submitPortfolio = (e: FormEvent) => {
    e.preventDefault();
    const err = portfolioUrlError(url);
    setUrlError(err);
    if (!err) void portfolio.run(url.trim());
  };

  return (
    <section className="card import-card" aria-labelledby="supp-title" data-testid="supplementary">
      <header className="card-head">
        <h3 className="card-title" id="supp-title">
          Add from other sources
        </h3>
        <Badge tone="progress" icon="alert">
          Untrusted source
        </Badge>
      </header>
      <p className="import-lede">
        Projects and notes that are not on your resume. Imported text is shown as plain text; check it before you rely on it. Imports never
        replace resume items, your own items or locked items.
      </p>
      <form className="import-row" onSubmit={submitGithub} aria-label="Import from GitHub" noValidate>
        <TextInput
          label="GitHub username"
          value={user}
          maxLength={39}
          autoComplete="off"
          spellCheck={false}
          placeholder="e.g. octocat"
          error={userError ?? undefined}
          onChange={(e) => {
            setUser(e.target.value);
            if (userError) setUserError(null);
          }}
        />
        <Button type="submit" busy={github.pending}>
          Import from GitHub
        </Button>
      </form>
      <form className="import-row" onSubmit={submitPortfolio} aria-label="Import a portfolio site" noValidate>
        <TextInput
          label="Portfolio address"
          type="url"
          value={url}
          maxLength={2048}
          spellCheck={false}
          placeholder="https://"
          error={urlError ?? undefined}
          onChange={(e) => {
            setUrl(e.target.value);
            if (urlError) setUrlError(null);
          }}
        />
        <Button type="submit" busy={portfolio.pending}>
          Import portfolio
        </Button>
      </form>
      <div className="import-row import-row-file">
        <p className="field-hint">Notes in a .txt or .md file, up to 1 MB. Headings become projects or roles, lists become bullets.</p>
        <Button busy={textFile.pending} onClick={() => void textFile.run()}>
          Import a text file…
        </Button>
      </div>
      {last ? <ImportSummary outcome={last} testId="ingest-result" onShow={() => onShowSource(last.kind)} /> : null}
    </section>
  );
}
