/**
 * Keychain safety for packaged test runs (macOS). The packaged app's keychain item, "rozgar Safe
 * Storage", is the same one a real installed Rozgar uses to unlock its data. Packaged runs delete
 * the item before and after (B2-10) so a re-signed build never meets an item it can't read; done
 * blindly, that destroyed a user's real key once (2026-11-18). So:
 *
 * - The first check records whether the item existed when this process started.
 * - If it did, it belongs to the user: `deleteKeychainItem()` refuses (throws), so the run stops
 *   before anything is launched or deleted. Run packaged tests on a separate macOS user account, or,
 *   knowing the installed Rozgar's data will become unreadable, set ROZGAR_ALLOW_KEYCHAIN_RESET=1.
 * - Otherwise every item seen later was created by this run, and deleting it is safe.
 */
import { spawnSync } from 'node:child_process';

export const KEYCHAIN_SERVICE = 'rozgar Safe Storage';

export const USER_KEYCHAIN_MESSAGE =
  `A "${KEYCHAIN_SERVICE}" keychain item already exists. It protects the data of an installed Rozgar, ` +
  'and packaged test runs would delete or replace it, making that data unreadable. Run packaged tests on a ' +
  'separate macOS user account, or set ROZGAR_ALLOW_KEYCHAIN_RESET=1 if you accept losing access to that data.';

/** Whether the login keychain holds the item now. */
export function keychainItemExists() {
  if (process.platform !== 'darwin') return false;
  return spawnSync('/usr/bin/security', ['find-generic-password', '-s', KEYCHAIN_SERVICE], { stdio: 'ignore' }).status === 0;
}

let userItemAtStart = null;

/** True when an item that this run did not create existed at the first check (and no override is set). */
export function userOwnsKeychainItem() {
  if (userItemAtStart === null) userItemAtStart = keychainItemExists() && process.env.ROZGAR_ALLOW_KEYCHAIN_RESET !== '1';
  return userItemAtStart;
}

/**
 * Deletes the item, but only when this run owns it (see the header); throws with
 * `USER_KEYCHAIN_MESSAGE` when it belongs to the user. Returns whether an item was deleted.
 */
export function deleteKeychainItem() {
  if (process.platform !== 'darwin') return false;
  if (userOwnsKeychainItem()) throw new Error(USER_KEYCHAIN_MESSAGE);
  return spawnSync('/usr/bin/security', ['delete-generic-password', '-s', KEYCHAIN_SERVICE], { encoding: 'utf8' }).status === 0;
}

/** Test hook: forget the recorded start state. */
export function resetKeychainGuardForTests() {
  userItemAtStart = null;
}
