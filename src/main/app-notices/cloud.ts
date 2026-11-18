/**
 * Cloud-synced folder detection (SECURITY §4: the tracker should not sit in a synced folder: sync
 * can leave conflicting copies while Excel or Rozgar writes it, and job descriptions and statuses
 * leave the computer). Pure path rules for macOS and Windows; `exists` (injected) adds the macOS
 * "Desktop & Documents in iCloud" case, where `~/Desktop` itself is synced.
 *
 * macOS: `~/Library/Mobile Documents/…` (iCloud Drive), `~/Library/CloudStorage/<Provider>-…`
 * (File Provider: OneDrive, Dropbox, GoogleDrive, iCloud), legacy `~/Dropbox`, `~/Google Drive`,
 * `~/OneDrive`, `/Volumes/GoogleDrive…`.
 * Windows: `%USERPROFILE%\OneDrive[ - Org]`, the `OneDrive*` environment folders,
 * `%USERPROFILE%\Dropbox[ (Team)]`, `%USERPROFILE%\iCloudDrive` / `iCloud Drive`, Google Drive for
 * desktop's `<letter>:\My Drive` / `Shared drives`, legacy `%USERPROFILE%\Google Drive`.
 */
import { posix, win32 } from 'node:path';

export type CloudProvider = 'iCloud Drive' | 'OneDrive' | 'Dropbox' | 'Google Drive';

export interface CloudCheckEnv {
  platform: NodeJS.Platform;
  /** The user's home directory. */
  home: string;
  /** Environment (Windows `OneDrive`, `OneDriveConsumer`, `OneDriveCommercial`). */
  env?: Readonly<Record<string, string | undefined>>;
  /** For the iCloud "Desktop & Documents" check; absent = skipped. */
  exists?: (path: string) => boolean;
}

/** A folder-name rule: matches one path segment (case-insensitive). */
const SEGMENT_RULES: ReadonlyArray<[RegExp, CloudProvider]> = [
  [/^onedrive(?:\s*-\s*.+)?$/i, 'OneDrive'],
  [/^dropbox(?:\s*\(.+\))?$/i, 'Dropbox'],
  [/^google\s?drive$/i, 'Google Drive'],
  [/^icloud\s?drive$/i, 'iCloud Drive'],
];

/** `~/Library/CloudStorage/<name>`: File Provider folders. */
function fileProvider(name: string): CloudProvider | null {
  if (/^onedrive/i.test(name)) return 'OneDrive';
  if (/^dropbox/i.test(name)) return 'Dropbox';
  if (/^googledrive/i.test(name)) return 'Google Drive';
  if (/^icloud/i.test(name)) return 'iCloud Drive';
  return null;
}

const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The provider whose synced folder contains `folder`, or null. */
export function cloudProviderOf(folder: string, env: CloudCheckEnv): CloudProvider | null {
  const windows = env.platform === 'win32';
  const p = windows ? win32 : posix;
  const abs = p.resolve(folder);
  const home = p.resolve(env.home);
  const inside = (root: string) => {
    const rel = p.relative(p.resolve(root), abs);
    return rel === '' || (!rel.startsWith('..') && !p.isAbsolute(rel));
  };
  const parts = abs.split(windows ? /[\\/]+/ : /\/+/).filter((s) => s !== '');

  if (windows) {
    for (const key of ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial']) {
      const root = env.env?.[key];
      if (root && root.trim() !== '' && inside(root)) return 'OneDrive';
    }
    // Google Drive for desktop mounts a drive letter with `My Drive` / `Shared drives` at its root.
    if (parts.length >= 2 && /^[a-z]:$/i.test(parts[0]!) && (eq(parts[1]!, 'My Drive') || eq(parts[1]!, 'Shared drives'))) return 'Google Drive';
  } else {
    const library = p.join(home, 'Library');
    if (inside(p.join(library, 'Mobile Documents'))) return 'iCloud Drive';
    const storage = p.join(library, 'CloudStorage');
    if (inside(storage)) {
      const name = p.relative(storage, abs).split('/')[0] ?? '';
      return fileProvider(name);
    }
    if (parts[0] === 'Volumes' && parts[1] !== undefined && /^googledrive/i.test(parts[1])) return 'Google Drive';
    // "Desktop & Documents Folders" in iCloud: ~/Desktop and ~/Documents are synced in place.
    if (env.platform === 'darwin' && env.exists) {
      for (const top of ['Desktop', 'Documents']) {
        if (inside(p.join(home, top)) && env.exists(p.join(library, 'Mobile Documents', 'com~apple~CloudDocs', top))) return 'iCloud Drive';
      }
    }
  }

  // Provider folders by name anywhere in the path (home folder, other drives, `My Drive`).
  for (const seg of parts) {
    for (const [re, provider] of SEGMENT_RULES) if (re.test(seg)) return provider;
    if (eq(seg, 'My Drive')) return 'Google Drive';
  }
  return null;
}
