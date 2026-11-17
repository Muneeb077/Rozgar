/**
 * Opt-in INTERACTIVE check of the re-auth prompts outside Electron (M2-4). Never run by tests or agents.
 *
 *   ROZGAR_SMOKE_LIVE=1 npx tsx scripts/smoke/reauth.mjs
 *
 * macOS: shows the system password sheet (LocalAuthentication, the path a Mac without Touch ID uses).
 * Windows: shows Windows Hello (PIN / fingerprint / face), the path every Windows PC tries first.
 * Prints ok / denied / unavailable. Try it once approving and once cancelling.
 * (Touch ID itself is Electron's `systemPreferences.promptTouchID`; check it in the app.)
 */
import { macPasswordPrompt, windowsHelloPrompt } from '../../src/main/reauth/prompts';

async function main() {
  if (process.env.ROZGAR_SMOKE_LIVE !== '1') {
    console.error('Refusing to run: set ROZGAR_SMOKE_LIVE=1 to show a real OS prompt.');
    process.exit(2);
  }
  const reason = 'test the Rozgar confirmation prompt';
  if (process.platform === 'darwin') console.log('macOS password sheet:', await macPasswordPrompt(reason));
  else if (process.platform === 'win32') console.log('Windows Hello:', await windowsHelloPrompt(reason));
  else console.log('No OS prompt on this platform; Rozgar shows a confirmation dialog.');
}

main().catch((err) => {
  console.error('smoke failed:', err?.message ?? err);
  process.exit(1);
});
