/** Shared setup for M2-1 discovery tests: a real encrypted DB in a temp dir. */
import type { Job } from '../../src/shared/contracts';
import { initDatabase, type RozgarDb } from '../../src/main/db/client';
import { createAppPaths, preparePrivateDirs } from '../../src/main/paths';
import { MIGRATIONS_FOLDER, fakeKeyWrapper, tempDir } from './security-core';

export interface TestDb {
  db: RozgarDb;
  cleanup(): void;
}

export async function openTestDb(prefix = 'rozgar-disc-'): Promise<TestDb> {
  const tmp = tempDir(prefix);
  const paths = createAppPaths(tmp.dir);
  preparePrivateDirs(paths);
  const db = await initDatabase({ paths, keyWrapper: fakeKeyWrapper(), migrationsFolder: MIGRATIONS_FOLDER });
  return {
    db,
    cleanup: () => {
      db.close();
      tmp.cleanup();
    },
  };
}

/** A contract-valid normalized job with overridable fields. */
export function makeJob(overrides: Partial<Job> = {}): Job {
  const externalId = overrides.externalId ?? 'j1';
  return {
    source: 'greenhouse',
    externalId,
    url: `https://boards.greenhouse.io/acme/jobs/${externalId}`,
    applyUrl: `https://boards.greenhouse.io/acme/jobs/${externalId}`,
    applyEmail: null,
    atsType: 'greenhouse',
    companyName: 'Acme',
    boardSlug: 'acme',
    title: `Software Developer ${externalId}`,
    location: 'Toronto, ON',
    city: 'Toronto',
    province: 'ON',
    remote: 'onsite',
    level: 'mid',
    roleFamily: 'tech',
    lang: 'en',
    description: 'Build things.',
    postedAt: null,
    ...overrides,
  };
}
