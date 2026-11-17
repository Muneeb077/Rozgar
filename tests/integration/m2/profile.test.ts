/**
 * `profile.get/set` (M2-5): every field is stored field-level encrypted (AAD = field name), so no
 * value is readable in the (decrypted) database; invalid patches are refused; damaged rows fall back
 * to defaults.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { defaultProfile } from '../../../src/shared/contracts';
import { profile as profileTable } from '../../../src/main/db/schema';
import type { IpcHandlers } from '../../../src/main/ipc/router';
import { createProfileStore, registerProfileHandlers } from '../../../src/main/profile';
import { openTestDb, type TestDb } from '../../helpers/discovery-db';
import { testCipher } from './helpers';

let t: TestDb;
beforeEach(async () => {
  t = await openTestDb('rozgar-m25-profile-');
});
afterEach(() => t.cleanup());

const SALARY = { min: 81234, max: 95678, currency: 'CAD' as const, period: 'year' as const };

describe('profile store', () => {
  it('round-trips, replaces only the given fields and survives a restart of the store', () => {
    const cipher = testCipher();
    const store = createProfileStore({ orm: t.db.orm, cipher });
    expect(store.get()).toEqual(defaultProfile());
    store.set({ salary: SALARY, requiresSponsorship: false, contact: { ...defaultProfile().contact, firstName: 'Jordan' } });
    store.set({ noticePeriod: '2 weeks' });
    const again = createProfileStore({ orm: t.db.orm, cipher }).get();
    expect(again).toMatchObject({ salary: SALARY, requiresSponsorship: false, noticePeriod: '2 weeks', contact: { firstName: 'Jordan' } });
  });

  it('stores ciphertext only: no value appears in the database rows', () => {
    const store = createProfileStore({ orm: t.db.orm, cipher: testCipher() });
    store.set({ salary: SALARY, selfId: { ...defaultProfile().selfId, gender: 'self_describe', genderSelfDescribe: 'Zyxwvu' }, contact: { ...defaultProfile().contact, email: 'jordan.testperson@example.com' } });
    const rows = t.db.orm.select().from(profileTable).all();
    expect(rows.map((r) => r.field).sort()).toEqual(['contact', 'salary', 'selfId']);
    const raw = Buffer.concat(rows.map((r) => r.valueEncrypted)).toString('latin1');
    for (const needle of ['81234', 'Zyxwvu', 'jordan.testperson', 'self_describe']) expect(raw).not.toContain(needle);
  });

  it('a row encrypted for another field (swapped blobs) or with another key is ignored', () => {
    const cipher = testCipher();
    const store = createProfileStore({ orm: t.db.orm, cipher });
    store.set({ salary: SALARY, noticePeriod: '1 month' });
    const rows = t.db.orm.select().from(profileTable).all();
    const salaryRow = rows.find((r) => r.field === 'salary')!;
    const noticeRow = rows.find((r) => r.field === 'noticePeriod')!;
    t.db.sqlite.prepare('UPDATE profile SET value_encrypted = ? WHERE id = ?').run(noticeRow.valueEncrypted, salaryRow.id);
    expect(createProfileStore({ orm: t.db.orm, cipher }).get().salary).toBeNull();
    expect(createProfileStore({ orm: t.db.orm, cipher: testCipher() }).get()).toEqual(defaultProfile());
  });

  it('handlers: invalid patches fail with a user-facing message and change nothing', () => {
    const store = createProfileStore({ orm: t.db.orm, cipher: testCipher() });
    const handlers: IpcHandlers = {};
    registerProfileHandlers(handlers, { profile: store });
    const set = handlers['profile.set'] as (p: unknown) => unknown;
    expect(() => set({ salary: { ...SALARY, min: 100, max: 10 } })).toThrow('The profile change is not valid');
    expect(store.get().salary).toBeNull();
    expect((handlers['profile.get'] as () => unknown)()).toEqual(defaultProfile());
  });

  it('notifies listeners after a save', () => {
    const store = createProfileStore({ orm: t.db.orm, cipher: testCipher() });
    const seen: unknown[] = [];
    store.onChange((p) => seen.push(p.noticePeriod));
    store.set({ noticePeriod: 'now' });
    expect(seen).toEqual(['now']);
  });
});
