/**
 * The dev / e2e build run unpackaged is a different app to macOS: name "rozgar-dev", so its keychain
 * item is "rozgar-dev Safe Storage", never the installed Rozgar's "rozgar Safe Storage" (2026-11-18:
 * an unpackaged run and a packaged test once shared that item and a user's key was lost). Through the
 * net guard, with the mock keychain: nothing here touches the real keychain.
 */
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { electron, expect, test } from './net-guard';
import { MOCK_KEYCHAIN } from './launch-args';

const appRoot = join(import.meta.dirname, '..', '..');

test('unpackaged Rozgar runs as "rozgar-dev" and keeps an explicit --user-data-dir', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'rozgar-devid-')));
  const app = await electron.launch({ args: [appRoot, `--user-data-dir=${dir}`, MOCK_KEYCHAIN], cwd: appRoot });
  try {
    await app.firstWindow();
    const id = await app.evaluate(({ app: a }) => ({ name: a.getName(), userData: a.getPath('userData'), packaged: a.isPackaged }));
    expect(id).toEqual({ name: 'rozgar-dev', userData: dir, packaged: false });
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
