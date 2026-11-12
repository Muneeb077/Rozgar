Throwaway TLS material for the local HTTPS test server in `tests/security/net/http-client.test.ts`.

- `ca.crt` — self-signed "Rozgar Test CA (tests only)"; trusted only by the test client via the `ca` option.
- `server.crt` / `server.key` — leaf for `api.github.com` and `boards-api.greenhouse.io`, signed by that CA.

Generated once with `openssl` (100-year validity). The key protects nothing: it is not trusted by any
system store and is never used by the app.
