/**
 * The conditions that raise app notices (M3-0b). Electron-free; file checks are injected.
 *
 * - `checkTracker(folder)`: `tracker_cloud_folder` when the tracker folder is inside a synced cloud
 *   folder (`cloud.ts`); `tracker_numbers` when `Tracker.numbers` is newer than `Tracker.xlsx` (or
 *   the `.xlsx` is gone), the same rule the tracker service refuses writes on. Resolved notices are
 *   removed, so a recurrence shows again.
 * - `gmailNotRevoked()`: the notice the wipe leaves for the next start (B2-12).
 * - `jobsClosed(ids)`: an `info` notice per closed posting that still has an open application
 *   (B2-04: warn, never block).
 */
import { createHash } from 'node:crypto';
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { GOOGLE_THIRD_PARTY_ACCESS_URL, type AppNotice } from '../../shared/contracts';
import { TRACKER_FILE_NAME, TRACKER_NUMBERS_NAME } from '../tracker/columns';
import { cloudProviderOf, type CloudCheckEnv } from './cloud';
import type { NoticeStore } from './store';

export const NOTICE_MESSAGES = {
  gmailNotRevoked: `Rozgar deleted its Gmail access on this computer, but Google did not confirm removing it. Remove Rozgar in your Google Account (Security, Third-party access: ${GOOGLE_THIRD_PARTY_ACCESS_URL}).`,
  trackerNumbers:
    'Tracker.xlsx was re-saved as a Numbers file. In Numbers, choose File, Export To, Excel, and save it as Tracker.xlsx in the same folder. Until then Rozgar cannot update the tracker.',
  trackerCloud: (provider: string) =>
    `Your tracker folder is inside ${provider}. Sync can create conflicting copies of Tracker.xlsx while Excel or Rozgar writes it, and the tracker (job descriptions, statuses) is copied to the cloud. A local folder is safer: choose one in Settings.`,
  jobClosed: (title: string, company: string) =>
    `"${title}" at ${company} is no longer listed on its job board. Your application is still open; check the posting before you fill or submit it.`,
} as const;

export interface FileStat {
  mtimeMs: number;
}

export interface NoticeServiceDeps {
  store: NoticeStore;
  /** Cloud-folder environment (default: this process's platform, home and env). */
  cloudEnv?: CloudCheckEnv;
  /** `fs.statSync` without throwing (null = missing). */
  stat?: (path: string) => FileStat | null;
  /** Job title/company of jobs that have an open (queued/prepared/filled) application. */
  openApplicationJobs?: (jobIds: readonly number[]) => Array<{ jobId: number; title: string; company: string }>;
}

export interface NoticeService {
  list(): AppNotice[];
  dismiss(id: string): void;
  checkTracker(folder: string | null): void;
  jobsClosed(jobIds: readonly number[]): void;
  /** `gmail.disconnect` returned `revoked: false` (M3-5, B3-01): the same notice the wipe leaves. */
  gmailNotRevoked(): void;
}

const short = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 16);

function defaultStat(path: string): FileStat | null {
  try {
    return statSync(path);
  } catch {
    return null;
  }
}

export function defaultCloudEnv(): CloudCheckEnv {
  return {
    platform: process.platform,
    home: homedir(),
    env: process.env,
    exists: (p) => defaultStat(p) !== null,
  };
}

/** The notice the wipe writes for the next start (no DB exists at that point). */
export function gmailNotRevokedNotice(now: Date): AppNotice {
  return { id: 'gmail_not_revoked', kind: 'gmail_not_revoked', message: NOTICE_MESSAGES.gmailNotRevoked, at: now.toISOString() };
}

export function createNoticeService(deps: NoticeServiceDeps): NoticeService {
  const { store } = deps;
  const stat = deps.stat ?? defaultStat;
  const cloudEnv = deps.cloudEnv ?? defaultCloudEnv();

  return {
    list: () => store.list(),
    dismiss: (id) => store.dismiss(id),

    checkTracker(folder) {
      if (folder === null) {
        store.resolve('tracker_cloud_folder:*');
        store.resolve('tracker_numbers:*');
        return;
      }
      const key = short(folder);
      const cloudId = `tracker_cloud_folder:${key}`;
      const numbersId = `tracker_numbers:${key}`;
      const provider = cloudProviderOf(folder, cloudEnv);
      // A notice of an earlier folder no longer applies.
      for (const id of store.list().map((n) => n.id)) {
        if ((id.startsWith('tracker_cloud_folder:') && id !== cloudId) || (id.startsWith('tracker_numbers:') && id !== numbersId)) store.resolve(id);
      }
      if (provider) store.raise(cloudId, 'tracker_cloud_folder', NOTICE_MESSAGES.trackerCloud(provider));
      else store.resolve(cloudId);

      const numbers = stat(join(folder, TRACKER_NUMBERS_NAME));
      const xlsx = stat(join(folder, TRACKER_FILE_NAME));
      if (numbers && (!xlsx || numbers.mtimeMs > xlsx.mtimeMs)) store.raise(numbersId, 'tracker_numbers', NOTICE_MESSAGES.trackerNumbers);
      else store.resolve(numbersId);
    },

    gmailNotRevoked() {
      store.raise('gmail_not_revoked', 'gmail_not_revoked', NOTICE_MESSAGES.gmailNotRevoked);
    },

    jobsClosed(jobIds) {
      if (!deps.openApplicationJobs || jobIds.length === 0) return;
      for (const j of deps.openApplicationJobs(jobIds)) {
        store.raise(`job_closed:${j.jobId}`, 'info', NOTICE_MESSAGES.jobClosed(j.title, j.company));
      }
    },
  };
}
