/**
 * Cloud-synced folder detection for the tracker notice (SECURITY §4): macOS and Windows path rules
 * (pure; Windows paths are checked with `path.win32`, no Windows machine needed).
 */
import { describe, expect, it } from 'vitest';
import { cloudProviderOf, type CloudCheckEnv } from '../../../src/main/app-notices';

const mac: CloudCheckEnv = { platform: 'darwin', home: '/Users/jordan' };
const win: CloudCheckEnv = {
  platform: 'win32',
  home: 'C:\\Users\\Jordan',
  env: { OneDrive: 'C:\\Users\\Jordan\\OneDrive', OneDriveCommercial: 'D:\\Work\\OneDrive - Contoso Ltd' },
};

describe('cloudProviderOf (macOS)', () => {
  it.each([
    ['/Users/jordan/Library/Mobile Documents/com~apple~CloudDocs', 'iCloud Drive'],
    ['/Users/jordan/Library/Mobile Documents/com~apple~CloudDocs/Jobs/Tracker', 'iCloud Drive'],
    ['/Users/jordan/Library/Mobile Documents/iCloud~com~example~app/Documents', 'iCloud Drive'],
    ['/Users/jordan/Library/CloudStorage/OneDrive-Personal/Jobs', 'OneDrive'],
    ['/Users/jordan/Library/CloudStorage/OneDrive-ContosoLtd', 'OneDrive'],
    ['/Users/jordan/Library/CloudStorage/Dropbox/Jobs', 'Dropbox'],
    ['/Users/jordan/Library/CloudStorage/GoogleDrive-jordan@example.com/My Drive/Jobs', 'Google Drive'],
    ['/Users/jordan/Library/CloudStorage/iCloudDrive-iCloudDrive/Jobs', 'iCloud Drive'],
    ['/Users/jordan/Dropbox/Jobs', 'Dropbox'],
    ['/Users/jordan/Dropbox (Personal)/Jobs', 'Dropbox'],
    ['/Users/jordan/Google Drive/Jobs', 'Google Drive'],
    ['/Users/jordan/OneDrive/Jobs', 'OneDrive'],
    ['/Volumes/GoogleDrive/My Drive/Jobs', 'Google Drive'],
    ['/Users/jordan/Library/Mobile Documents/com~apple~CloudDocs/../com~apple~CloudDocs/x', 'iCloud Drive'],
  ])('%s → %s', (folder, provider) => {
    expect(cloudProviderOf(folder, mac)).toBe(provider);
  });

  it.each(['/Users/jordan/Jobs', '/Users/jordan/Documents/Rozgar', '/Users/jordan/Library/Application Support/Rozgar', '/Users/jordan/Library/CloudStorage/Box-Box/x', '/tmp/tracker', '/Users/jordan/Library/Mobile Documents2/x'])(
    '%s → none',
    (folder) => {
      expect(cloudProviderOf(folder, mac)).toBeNull();
    },
  );

  it('Desktop & Documents in iCloud: ~/Desktop and ~/Documents count when the iCloud copy exists', () => {
    const synced = new Set(['/Users/jordan/Library/Mobile Documents/com~apple~CloudDocs/Desktop']);
    const env = { ...mac, exists: (p: string) => synced.has(p) };
    expect(cloudProviderOf('/Users/jordan/Desktop/Jobs', env)).toBe('iCloud Drive');
    expect(cloudProviderOf('/Users/jordan/Documents/Jobs', env)).toBeNull();
    expect(cloudProviderOf('/Users/jordan/Desktop/Jobs', mac)).toBeNull();
  });
});

describe('cloudProviderOf (Windows)', () => {
  it.each([
    ['C:\\Users\\Jordan\\OneDrive\\Jobs', 'OneDrive'],
    ['c:\\users\\jordan\\onedrive\\Jobs', 'OneDrive'],
    ['D:\\Work\\OneDrive - Contoso Ltd\\Tracker', 'OneDrive'],
    ['C:\\Users\\Jordan\\OneDrive - Personal\\Jobs', 'OneDrive'],
    ['C:\\Users\\Jordan\\Dropbox\\Jobs', 'Dropbox'],
    ['C:\\Users\\Jordan\\Dropbox (Team)\\Jobs', 'Dropbox'],
    ['C:\\Users\\Jordan\\iCloudDrive\\Jobs', 'iCloud Drive'],
    ['C:\\Users\\Jordan\\iCloud Drive\\Jobs', 'iCloud Drive'],
    ['G:\\My Drive\\Jobs', 'Google Drive'],
    ['G:\\Shared drives\\Team\\Jobs', 'Google Drive'],
    ['C:\\Users\\Jordan\\Google Drive\\Jobs', 'Google Drive'],
    ['G:/My Drive/Jobs', 'Google Drive'],
  ])('%s → %s', (folder, provider) => {
    expect(cloudProviderOf(folder, win)).toBe(provider);
  });

  it.each(['C:\\Users\\Jordan\\Documents\\Jobs', 'D:\\Tracker', 'C:\\Users\\Jordan\\OneDriveBackup\\x', 'C:\\Users\\Jordan\\Drive\\x'])('%s → none', (folder) => {
    expect(cloudProviderOf(folder, win)).toBeNull();
  });
});
