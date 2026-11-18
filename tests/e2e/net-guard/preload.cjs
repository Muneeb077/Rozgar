/**
 * B2-08 e2e no-network guard, Node side. Preloaded with `electron -r` by `tests/e2e/net-guard.ts`
 * for every app launch (Playwright strips `NODE_OPTIONS` from Electron launches), and passed on to
 * Node children (utility processes, forks) via `NODE_OPTIONS`.
 * Unpackaged runs only.
 *
 * Refuses, and records to `ROZGAR_E2E_NET_LOG`:
 * - any TCP/TLS connect (`net.Socket#connect`: http, https, tls, undici fetch) to a host that is not
 *   loopback (`localhost`, `127.0.0.0/8`, `::1`); Unix sockets / pipes are allowed. A loopback *name*
 *   is checked again on the address its lookup returns (a custom `lookup`, B2-F07);
 * - DNS lookups / resolves of a non-loopback name (`dns`, `dns/promises`, `dns.Resolver`, every
 *   record type), `reverse` of any address and `lookupService` of a non-loopback one, so no query
 *   leaves either;
 * - Node children spawned with an explicit `env` (and Electron `utilityProcess.fork` with one) get
 *   the guard's `NODE_OPTIONS` and log variables added (B2-F07);
 * - UDP (`dgram`): `send` / `connect` to a non-loopback address and `bind` to a non-loopback or
 *   wildcard address (B2-R11);
 * - `shell.openExternal` (would open the user's real browser), unless a spec replaced it;
 * and adds the recording proxy + "resolve nothing" switches to any Chrome/Edge that a process spawns
 * (the Rozgar browser), so its traffic is refused and recorded by the proxy too.
 *
 * Chromium traffic of the Electron app itself (net.fetch, session, renderer) goes to the recording
 * proxy given on the command line (`--proxy-server`), which refuses and records it.
 *
 * Each record carries a short stack (where the attempt came from) and the guard announces itself as
 * `globalThis.__rozgarNetGuard` (both folded in from Tester A's former `tests/helpers/net-guard-preload.cjs`,
 * which this file replaces since M2 round 2: one guard).
 *
 * Remaining gaps (not covered by this preload or `tests/e2e/net-guard.ts`):
 * - packaged-build specs: the fused binary refuses `-r`, `NODE_OPTIONS` and is spawned as a plain
 *   process; they are opt-in (`ROZGAR_PACKAGED_EXE`) and never run by agents;
 * - Chrome launched by a spec itself (not by the app) is guarded only if the spec passes
 *   `guardedBrowserArgs()` from `net-guard.ts` (apply.spec / apply-guard.spec do);
 * - Electron `utilityProcess` children load the guard through `NODE_OPTIONS` (verified by
 *   `m2-finalB-guard.spec.ts`; an explicit `env` is patched, B2-F07); a child that clears
 *   `NODE_OPTIONS` itself, or a non-Node child (Tectonic), is not guarded by this preload;
 * - raw native code / addons opening sockets without Node's `net`/`dgram` (none in Rozgar);
 * - Node `http2.connect` and QUIC go through `net`/`tls` today and are covered only that way.
 */
/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS preload for `electron -r` */
'use strict';
const fs = require('node:fs');
const net = require('node:net');
const dns = require('node:dns');
const childProcess = require('node:child_process');
const { syncBuiltinESMExports } = require('node:module');

const LOG = process.env.ROZGAR_E2E_NET_LOG;
const PROXY = process.env.ROZGAR_E2E_NET_PROXY;
const BROWSER_PROXY = process.env.ROZGAR_E2E_NET_BROWSER_PROXY || PROXY;
const MARK = Symbol.for('rozgar.e2e.netGuard');

if (LOG && !globalThis[MARK]) {
  globalThis[MARK] = true;
  // Node children of the app (utility processes, forks) load the guard too.
  if (!String(process.env.NODE_OPTIONS || '').includes(__filename)) {
    process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS || ''} --require ${JSON.stringify(__filename)}`.trim();
  }

  const record = (kind, target) => {
    try {
      const stack = String(new Error().stack || '').split('\n').slice(3, 9).map((l) => l.trim()).join(' | ').slice(0, 1000);
      fs.appendFileSync(
        LOG,
        `${JSON.stringify({ at: new Date().toISOString(), pid: process.pid, process: process.type || 'node', kind, target: String(target).slice(0, 500), stack })}\n`,
      );
    } catch {
      // Never break the app under test because the log is gone.
    }
  };

  const isLoopback = (host) => {
    if (host === undefined || host === null || host === '') return true; // Node's default is localhost
    const h = String(host).replace(/^\[|\]$/g, '').toLowerCase();
    if (h === 'localhost' || h.endsWith('.localhost')) return true;
    if (net.isIPv4(h)) return h.startsWith('127.');
    if (net.isIPv6(h)) return h === '::1' || /^::ffff:127\./.test(h);
    return false;
  };

  const refused = (target) => {
    const err = new Error(`net-guard (B2-08, e2e): connection to ${target} refused`);
    err.code = 'ECONNREFUSED';
    err.rozgarNetGuard = true;
    return err;
  };

  // --- TCP / TLS -------------------------------------------------------------------------------
  /** Wraps a `lookup(host, options, cb)` so a non-loopback result is refused and recorded (B2-F07). */
  const guardLookup = (lookup, port) =>
    function guardedLookup(hostname, options, cb) {
      const callback = typeof options === 'function' ? options : cb;
      const opts = typeof options === 'function' ? {} : options;
      return lookup.call(this, hostname, opts, (err, address, family) => {
        if (err) return callback(err);
        const list = Array.isArray(address) ? address.map((a) => a && a.address) : [address];
        const bad = list.find((a) => !isLoopback(a));
        if (bad === undefined) return callback(err, address, family);
        const target = `${bad}:${port}`;
        record('tcp', target);
        return callback(refused(target));
      });
    };
  const connect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function guardedConnect(...args) {
    let opts = args[0];
    if (Array.isArray(opts)) opts = opts[0]; // internal normalized form
    let host;
    let port;
    if (opts !== null && typeof opts === 'object') {
      if (opts.path !== undefined && (opts.host ?? opts.hostname) === undefined) return connect.apply(this, args); // IPC / Unix socket
      host = opts.host ?? opts.hostname;
      port = opts.port;
    } else if (typeof opts === 'string' && !/^\d+$/.test(opts)) {
      return connect.apply(this, args); // path
    } else {
      port = opts;
      host = typeof args[1] === 'string' ? args[1] : undefined;
    }
    if (isLoopback(host)) {
      // B2-F07: a loopback *name* resolves through a lookup that may return any address (a custom
      // `lookup`, a poisoned hosts file): check the address it actually connects to.
      if (opts !== null && typeof opts === 'object' && host !== undefined && host !== null && host !== '' && net.isIP(String(host).replace(/^\[|\]$/g, '')) === 0) {
        const guarded = { ...opts, lookup: guardLookup(opts.lookup || dns.lookup, port) };
        // The normalized array form carries an internal marker symbol: replace its element in place.
        if (Array.isArray(args[0])) args[0][0] = guarded;
        else args[0] = guarded;
      }
      return connect.apply(this, args);
    }
    const target = `${host}:${port}`;
    record('tcp', target);
    process.nextTick(() => this.destroy(refused(target)));
    return this;
  };

  // --- DNS ---------------------------------------------------------------------------------------
  // An IP literal resolves to itself without a query (Node's dgram looks up `0.0.0.0` on an implicit
  // bind); the connect / send checks still refuse non-loopback addresses.
  const isIpLiteral = (name) => net.isIP(String(name).replace(/^\[|\]$/g, '')) !== 0;
  const notFound = (name) => {
    const err = new Error(`e2e net guard (B2-08): DNS lookup of ${name} refused`);
    err.code = 'ENOTFOUND';
    err.hostname = name;
    return err;
  };
  const wrapCb = (obj, key) => {
    const orig = obj[key];
    if (typeof orig !== 'function') return;
    obj[key] = function guardedDns(name, ...rest) {
      if (isLoopback(name) || isIpLiteral(name)) return orig.call(this, name, ...rest);
      record(`dns.${key}`, name);
      const cb = rest.reverse().find((x) => typeof x === 'function');
      if (cb) process.nextTick(() => cb(notFound(name)));
      return undefined;
    };
  };
  const wrapPromise = (obj, key) => {
    const orig = obj[key];
    if (typeof orig !== 'function') return;
    obj[key] = function guardedDnsPromise(name, ...rest) {
      if (isLoopback(name) || isIpLiteral(name)) return orig.call(this, name, ...rest);
      record(`dns.promises.${key}`, name);
      return Promise.reject(notFound(name));
    };
  };
  const RESOLVE = [
    'lookup', 'resolve', 'resolve4', 'resolve6', 'resolveAny', 'resolveCname', 'resolveTxt', 'resolveSrv', 'resolveMx', 'resolveNs',
    // B2-F07: the remaining record types.
    'resolvePtr', 'resolveSoa', 'resolveNaptr', 'resolveCaa', 'resolveTlsa',
  ];
  for (const k of RESOLVE) {
    wrapCb(dns, k);
    wrapPromise(dns.promises, k);
    wrapCb(dns.Resolver.prototype, k);
    wrapPromise(dns.promises.Resolver.prototype, k);
  }
  // B2-F07: `reverse(ip)` sends a PTR query for any address (always refused); `lookupService(ip, port)`
  // is allowed for loopback addresses only.
  const wrapAddr = (obj, key, promise, allowLoopback) => {
    const orig = obj[key];
    if (typeof orig !== 'function') return;
    obj[key] = function guardedDnsAddr(address, ...rest) {
      if (allowLoopback && isLoopback(address)) return orig.call(this, address, ...rest);
      record(`dns.${promise ? 'promises.' : ''}${key}`, address);
      if (promise) return Promise.reject(notFound(address));
      const cb = rest.reverse().find((x) => typeof x === 'function');
      if (cb) process.nextTick(() => cb(notFound(address)));
      return undefined;
    };
  };
  for (const [obj, promise] of [[dns, false], [dns.promises, true], [dns.Resolver.prototype, false], [dns.promises.Resolver.prototype, true]]) {
    wrapAddr(obj, 'reverse', promise, false);
    wrapAddr(obj, 'lookupService', promise, true);
  }

  // --- UDP (dgram), B2-R11 -------------------------------------------------------------------------
  const dgram = require('node:dgram');
  const udpRefused = (target) => {
    const err = refused(target);
    err.message = `net-guard (B2-08, e2e): UDP to ${target} refused`;
    return err;
  };
  const isWildcard = (h) => h === '0.0.0.0' || h === '::' || h === '0:0:0:0:0:0:0:0';
  const send = dgram.Socket.prototype.send;
  dgram.Socket.prototype.send = function guardedSend(msg, ...rest) {
    // send(msg[, offset, length], port[, address][, cb]); a connected socket: send(msg[, cb]).
    const nums = [];
    let i = 0;
    while (i < rest.length && typeof rest[i] === 'number' && nums.length < 3) nums.push(rest[i++]);
    const port = nums.length === 3 ? nums[2] : nums[0];
    const address = typeof rest[i] === 'string' ? rest[i] : undefined;
    if (port === undefined || isLoopback(address)) return send.call(this, msg, ...rest);
    const target = `${address}:${port}`;
    record('udp', target);
    const err = udpRefused(target);
    const cb = rest.find((x) => typeof x === 'function');
    process.nextTick(() => (cb ? cb(err) : this.emit('error', err)));
    return undefined;
  };
  const udpConnect = dgram.Socket.prototype.connect;
  if (typeof udpConnect === 'function') {
    dgram.Socket.prototype.connect = function guardedUdpConnect(port, address, ...rest) {
      const host = typeof address === 'string' ? address : undefined;
      if (isLoopback(host)) return udpConnect.call(this, port, address, ...rest);
      const target = `${host}:${port}`;
      record('udp.connect', target);
      process.nextTick(() => this.emit('error', udpRefused(target)));
      return undefined;
    };
  }
  const bind = dgram.Socket.prototype.bind;
  dgram.Socket.prototype.bind = function guardedBind(...args) {
    const a = args[0];
    const host = a !== null && typeof a === 'object' ? a.address : typeof args[1] === 'string' ? args[1] : undefined;
    // No address: Node binds for a send it already checked; an explicit one must be loopback.
    if (host === undefined || (!isWildcard(host) && isLoopback(host))) return bind.apply(this, args);
    const port = a !== null && typeof a === 'object' ? a.port : a;
    record('udp.bind', `${host}:${port ?? 0}`);
    process.nextTick(() => this.emit('error', udpRefused(`${host}:${port ?? 0}`)));
    return this;
  };

  // --- Browsers spawned by the app (the Rozgar browser) -------------------------------------------
  const isBrowser = (file) => /(google chrome|chromium|microsoft edge|msedge|chrome(\.exe)?$)/i.test(String(file));
  const browserArgs = () => [
    ...(BROWSER_PROXY ? [`--proxy-server=${BROWSER_PROXY}`] : []),
    '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost , EXCLUDE 127.0.0.1',
  ];
  for (const k of ['spawn', 'execFile']) {
    const orig = childProcess[k];
    childProcess[k] = function guardedSpawn(file, args, ...rest) {
      if (isBrowser(file)) {
        record('browser-launch', file); // informational, not an attempt
        const list = Array.isArray(args) ? args : [];
        const child = orig.call(this, file, [...list, ...browserArgs()], ...(Array.isArray(args) ? rest : [args, ...rest].filter((x) => x !== undefined)));
        // B3-04: the launcher's teardown waits for this pid to exit (informational line, same kind).
        if (child && typeof child.pid === 'number') record('browser-launch', `pid:${child.pid}`);
        return child;
      }
      return orig.call(this, file, args, ...rest);
    };
  }

  // --- Children spawned with an explicit `env` (B2-F07) ---------------------------------------------
  // `NODE_OPTIONS` above reaches only children that inherit `process.env`. A child given its own
  // `env` gets the guard's variables added (`NODE_OPTIONS` is ignored by non-Node programs).
  const GUARD_VARS = ['ROZGAR_E2E_NET_LOG', 'ROZGAR_E2E_NET_PROXY', 'ROZGAR_E2E_NET_BROWSER_PROXY'];
  const requireFlag = `--require ${JSON.stringify(__filename)}`;
  const withGuardEnv = (env) => {
    const out = { ...env };
    const opts = String(out.NODE_OPTIONS || '');
    if (!opts.includes(__filename)) out.NODE_OPTIONS = `${opts} ${requireFlag}`.trim();
    for (const v of GUARD_VARS) if (process.env[v] !== undefined && out[v] === undefined) out[v] = process.env[v];
    return out;
  };
  const guardOptions = (list) => {
    const i = list.findIndex((x) => x !== null && typeof x === 'object' && !Array.isArray(x));
    if (i >= 0 && list[i].env !== undefined && list[i].env !== null) list[i] = { ...list[i], env: withGuardEnv(list[i].env) };
    return list;
  };
  for (const k of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) {
    const orig = childProcess[k];
    if (typeof orig !== 'function') continue;
    childProcess[k] = function guardedEnvSpawn(file, ...rest) {
      return orig.call(this, file, ...guardOptions(rest));
    };
  }

  syncBuiltinESMExports();
  globalThis.__rozgarNetGuard = { log: LOG };

  // --- shell.openExternal (Electron main only; `electron` is requirable after bootstrap) ----------
  if (process.type === 'browser') {
    process.nextTick(() => {
      try {
        const { shell } = require('electron');
        shell.openExternal = function guardedOpenExternal(url) {
          record('openExternal', url);
          return Promise.reject(new Error('e2e net guard (B2-08): shell.openExternal refused'));
        };
        // B2-F07: a utility process given its own `env` still loads the guard.
        const { utilityProcess } = require('electron');
        if (utilityProcess && typeof utilityProcess.fork === 'function') {
          const fork = utilityProcess.fork.bind(utilityProcess);
          utilityProcess.fork = (modulePath, ...rest) => fork(modulePath, ...guardOptions(rest));
        }
      } catch {
        // Not in Electron main.
      }
    });
  }
}
