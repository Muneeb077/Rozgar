/**
 * Opt-in LIVE check of the Gmail integration (M2-4). Never run by tests or agents.
 *
 *   ROZGAR_SMOKE_LIVE=1 GMAIL_CLIENT_ID=....apps.googleusercontent.com GMAIL_CLIENT_SECRET=GOCSPX-... \
 *     npx tsx scripts/smoke/gmail.mjs
 *
 * Uses the real GmailService and HttpClient against Google: prints the sign-in URL (open it in
 * your browser), waits for the loopback redirect, exchanges the code (PKCE), reads your address,
 * creates ONE draft addressed to yourself with a tiny PDF attached, then disconnects (revokes the
 * token). It never sends anything: check Gmail > Drafts, then delete the draft.
 * The token is kept only in memory-wrapped form in a temp dir that is deleted at the end.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createGmailService, createGmailTokenStore } from '../../src/main/gmail';
import { createHttpClient } from '../../src/main/net/http';

function memoryKeyWrapper() {
  const key = randomBytes(32);
  return {
    isAvailable: () => Promise.resolve(true),
    wrap(text) {
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', key, iv);
      const ct = Buffer.concat([c.update(text, 'utf8'), c.final()]);
      return Promise.resolve(Buffer.concat([iv, c.getAuthTag(), ct]));
    },
    unwrap(blob) {
      const d = createDecipheriv('aes-256-gcm', key, blob.subarray(0, 12));
      d.setAuthTag(blob.subarray(12, 28));
      return Promise.resolve({ value: Buffer.concat([d.update(blob.subarray(28)), d.final()]).toString('utf8'), shouldRewrap: false });
    },
  };
}

async function main() {
  if (process.env.ROZGAR_SMOKE_LIVE !== '1') {
    console.error('Refusing to run: set ROZGAR_SMOKE_LIVE=1 to talk to the real Google APIs.');
    process.exit(2);
  }
  const clientId = process.env.GMAIL_CLIENT_ID;
  const clientSecret = process.env.GMAIL_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    console.error('Set GMAIL_CLIENT_ID and GMAIL_CLIENT_SECRET (see docs/setup/GMAIL.md).');
    process.exit(2);
  }
  const dir = mkdtempSync(join(tmpdir(), 'rozgar-smoke-gmail-'));
  try {
    const gmail = createGmailService({
      http: createHttpClient({ version: 'smoke' }),
      store: createGmailTokenStore(join(dir, 'gmail.enc.json'), memoryKeyWrapper()),
      clientCredentials: () => Promise.resolve({ clientId, clientSecret }),
      openExternal: (url) => {
        console.log('\nOpen this address in your browser and approve access:\n\n' + url + '\n');
        return Promise.resolve();
      },
    });
    const { email } = await gmail.connect();
    console.log('connected as', email, gmail.status());
    const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'latin1');
    const draft = await gmail.createDraft({
      to: email,
      subject: 'Rozgar smoke test draft (safe to delete)',
      body: 'This draft was created by scripts/smoke/gmail.mjs. Rozgar never sends email.',
      attachment: { filename: 'rozgar-smoke.pdf', data: pdf },
    });
    console.log('draft created:', draft.draftId, '(check Gmail > Drafts, then delete it)');
    console.log('disconnect:', await gmail.disconnect());
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('smoke failed:', err?.code ?? '', err?.message ?? err);
  process.exit(1);
});
