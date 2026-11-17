/**
 * Profile store (SYSTEM_DESIGN §4 PROFILE, SECURITY §4.1): one `profile` row per top-level field,
 * each value field-level encrypted (AES-256-GCM, `core.fieldCipher`, AAD = field name) on top of the
 * encrypted database. Every field is encrypted, not only self-ID / salary / sponsorship: contact
 * details and saved answers are just as personal, and one rule is easier to keep.
 *
 * A row that fails to decrypt or validate (moved between fields, damaged) is ignored and that field
 * falls back to its default; it is never returned half-parsed.
 */
import { eq } from 'drizzle-orm';
import { ProfilePatchSchema, ProfileSchema, type Profile, type ProfilePatch } from '../../shared/contracts';
import type { RozgarOrm } from '../db/client';
import type { FieldCipher } from '../db/field-crypto';
import { profile } from '../db/schema';
import type { Logger } from '../log/logger';

export const PROFILE_FIELDS = Object.keys(ProfileSchema.shape) as (keyof Profile)[];

export interface ProfileStore {
  get(): Profile;
  /** Replaces the given top-level fields; returns the full profile. Throws on an invalid result. */
  set(patch: ProfilePatch): Profile;
  onChange(listener: (p: Profile) => void): () => void;
}

export class ProfileValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProfileValidationError';
  }
}

export function createProfileStore(deps: { orm: RozgarOrm; cipher: FieldCipher; log?: Logger }): ProfileStore {
  const { orm, cipher } = deps;
  const log = deps.log?.child('profile');
  const listeners = new Set<(p: Profile) => void>();
  let cache: Profile | null = null;

  function load(): Profile {
    const stored: Record<string, unknown> = {};
    for (const r of orm.select().from(profile).all()) {
      if (!(PROFILE_FIELDS as string[]).includes(r.field)) continue;
      try {
        const value = cipher.decryptJson(r.valueEncrypted, r.field);
        const one = ProfileSchema.shape[r.field as keyof Profile].safeParse(value);
        if (one.success) stored[r.field] = one.data;
        else log?.warn('profile field invalid; using the default', { field: r.field });
      } catch {
        log?.warn('profile field unreadable; using the default', { field: r.field });
      }
    }
    const parsed = ProfileSchema.safeParse(stored);
    return parsed.success ? parsed.data : ProfileSchema.parse({});
  }

  return {
    get() {
      cache ??= load();
      return structuredClone(cache);
    },

    set(patch) {
      const checked = ProfilePatchSchema.safeParse(patch);
      if (!checked.success) throw new ProfileValidationError('The profile change is not valid');
      const next = ProfileSchema.safeParse({ ...(cache ?? load()), ...checked.data });
      if (!next.success) throw new ProfileValidationError('The profile change is not valid');
      const fields = Object.keys(checked.data) as (keyof Profile)[];
      const at = new Date().toISOString();
      orm.transaction(() => {
        for (const field of fields) {
          const valueEncrypted = cipher.encryptJson(next.data[field], field);
          const existing = orm.select({ id: profile.id }).from(profile).where(eq(profile.field, field)).get();
          if (existing) orm.update(profile).set({ valueEncrypted, updatedAt: at }).where(eq(profile.id, existing.id)).run();
          else orm.insert(profile).values({ field, valueEncrypted, updatedAt: at }).run();
        }
      });
      cache = next.data;
      log?.info('profile updated', { fields: fields.join(',') });
      for (const l of listeners) {
        try {
          l(structuredClone(next.data));
        } catch {
          // A listener never fails the save.
        }
      }
      return structuredClone(next.data);
    },

    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
