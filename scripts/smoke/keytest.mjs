/**
 * Opt-in LIVE check of "Test connection" (`secrets.test`, M2-4). Never run by tests or agents.
 *
 *   ROZGAR_SMOKE_LIVE=1 ANTHROPIC_API_KEY=... ADZUNA_APP_ID=... ADZUNA_APP_KEY=... \
 *     JOOBLE_API_KEY=... GITHUB_TOKEN=... npx tsx scripts/smoke/keytest.mjs
 *
 * Runs the same one-request, read-only test the app runs for every key that is set (unset ones are
 * reported as "No ... saved"). Prints only the result messages, never a key. Costs nothing.
 */
import { createKeyTester } from '../../src/main/keytest';
import { createHttpClient } from '../../src/main/net/http';

const ENV = {
  anthropic_api_key: 'ANTHROPIC_API_KEY',
  adzuna_app_id: 'ADZUNA_APP_ID',
  adzuna_app_key: 'ADZUNA_APP_KEY',
  jooble_api_key: 'JOOBLE_API_KEY',
  github_token: 'GITHUB_TOKEN',
};

async function main() {
  if (process.env.ROZGAR_SMOKE_LIVE !== '1') {
    console.error('Refusing to run: set ROZGAR_SMOKE_LIVE=1 to call the real APIs.');
    process.exit(2);
  }
  const tester = createKeyTester({
    http: createHttpClient({ version: 'smoke' }),
    secrets: { getForUse: (name) => Promise.resolve(process.env[ENV[name]] || null) },
  });
  for (const name of ['anthropic_api_key', 'adzuna_app_id', 'jooble_api_key', 'github_token']) {
    const r = await tester.test(name);
    console.log(`${name.padEnd(18)} ${r.ok ? 'OK  ' : 'FAIL'} ${r.message}`);
  }
}

main().catch((err) => {
  console.error('smoke failed:', err?.message ?? err);
  process.exit(1);
});
