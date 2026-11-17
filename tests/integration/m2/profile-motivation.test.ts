/**
 * Round 5 (Fixer M2-J, pre-approved contract change): `Profile.letterMotivation`, the user's own
 * motivation text for cover letters. Optional (default ''), at most 1500 characters, accepted by
 * `profile.set`, and stored field-level encrypted like every other Profile field.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultProfile, ProfilePatchSchema } from '../../../src/shared/contracts';
import { profile as profileTable } from '../../../src/main/db/schema';
import type { IpcHandlers } from '../../../src/main/ipc/router';
import { createProfileStore, PROFILE_FIELDS, registerProfileHandlers } from '../../../src/main/profile';
import { openTestDb, type TestDb } from '../../helpers/discovery-db';
import { testCipher } from './helpers';

let t: TestDb;
beforeEach(async () => {
  t = await openTestDb('rozgar-m2j-profile-');
});
afterEach(() => t.cleanup());

const TEXT = 'Quixotic lighthouse dashboards are what I like to build.';

describe('Profile.letterMotivation', () => {
  it('defaults to empty and is a Profile field', () => {
    expect(defaultProfile().letterMotivation).toBe('');
    expect(PROFILE_FIELDS).toContain('letterMotivation');
  });

  it('round-trips through profile.set, encrypted at rest', () => {
    const cipher = testCipher();
    const store = createProfileStore({ orm: t.db.orm, cipher });
    store.set({ letterMotivation: TEXT });
    expect(createProfileStore({ orm: t.db.orm, cipher }).get().letterMotivation).toBe(TEXT);
    const rows = t.db.orm.select().from(profileTable).all();
    expect(rows.map((r) => r.field)).toEqual(['letterMotivation']);
    expect(Buffer.concat(rows.map((r) => r.valueEncrypted)).toString('latin1')).not.toContain('Quixotic');
  });

  it('validation: at most 1500 characters, a string only', () => {
    const store = createProfileStore({ orm: t.db.orm, cipher: testCipher() });
    const handlers: IpcHandlers = {};
    registerProfileHandlers(handlers, { profile: store });
    const set = handlers['profile.set'] as (p: unknown) => unknown;
    expect(() => set({ letterMotivation: 'x'.repeat(1501) })).toThrow('The profile change is not valid');
    expect(() => set({ letterMotivation: 42 })).toThrow('The profile change is not valid');
    expect(ProfilePatchSchema.safeParse({ letterMotivation: 'x'.repeat(1500) }).success).toBe(true);
    expect(store.get().letterMotivation).toBe('');
  });
});
