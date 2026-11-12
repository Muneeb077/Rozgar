import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { stopCoverage } from 'node:v8';
import {
  BrowserWindow,
  Menu,
  app,
  dialog,
  ipcMain,
  protocol,
  safeStorage,
  session,
  shell,
  type MenuItemConstructorOptions,
  type Session,
  type WebContents,
} from 'electron';
import { describeStartupError, initCore, wipeLocalData, type Core } from './db/bootstrap';
import { createWipeGate, createWipeHandler, gateHandlers } from './db/wipe';
import { createExternalLinkOpener } from './external-links';
import { createIpcRouter, type IpcHandlers, type IpcSenderEvent } from './ipc/router';
import { firstDisallowedSwitch, firstForbiddenEnv, switchName } from './launch-switches';
import { applyPrivateUmask } from './paths';
import { createAppProtocolHandler } from './protocol';
import {
  APP_INDEX_URL,
  APP_SCHEME,
  buildCsp,
  isTrustedRendererUrl,
  parseDevServerUrl,
  type RendererLocation,
} from './security';
import { createSafeStorageKeyWrapper } from './secrets/key-wrapper';
import { registerSecretsHandlers } from './secrets/handlers';
import { toSecretsWriter } from './secrets/store';
import { registerSettingsHandlers } from './settings/handlers';
import { startStartupTexSweep } from './resume/compiler';

const APP_TITLE = 'Rozgar';
const mainDir = import.meta.dirname;
const rendererDir = join(mainDir, '../renderer');
const migrationsDir = join(mainDir, 'migrations');

// Owner-only permissions for everything this process creates (SECURITY §4.1); no-op on Windows.
applyPrivateUmask();

/**
 * Packaged builds accept only the switches a normal launch passes (B1-RB06, `./launch-switches.ts`);
 * any other switch on the command line makes the app exit 1.
 *
 * Second layer, on Chromium's parsed command line: switches that would let another local process
 * drive or weaken a packaged build: remote debugging (CDP access to the renderer and its IPC bridge)
 * and Chromium's mock keychain (a fixed key instead of the OS keychain), plus switches that weaken the
 * renderer sandbox, web security or V8, or reroute network traffic (TesterB note 3). The fuses
 * already disable `--inspect` and `ELECTRON_RUN_AS_NODE`.
 */
const FORBIDDEN_PACKAGED_SWITCHES = [
  'remote-debugging-port',
  'remote-debugging-pipe',
  'use-mock-keychain',
  'no-sandbox',
  'disable-web-security',
  'js-flags',
  'proxy-server',
  'host-rules',
  'host-resolver-rules',
];
function refusedPackagedSwitch(): string | undefined {
  const disallowed = firstDisallowedSwitch(process.argv.slice(1), process.platform);
  if (disallowed !== undefined) return switchName(disallowed);
  const forbidden = FORBIDDEN_PACKAGED_SWITCHES.find((s) => app.commandLine.hasSwitch(s));
  return forbidden === undefined ? undefined : `--${forbidden}`;
}
const forbiddenSwitch = app.isPackaged ? refusedPackagedSwitch() : undefined;
/** B1-RB2-05: env forms of refused switches / Node debug hooks (`./launch-switches.ts`). */
const forbiddenEnv = app.isPackaged && forbiddenSwitch === undefined ? firstForbiddenEnv(process.env) : undefined;
/** Only unpackaged runs may use a dev server, and only on loopback. */
const devServerUrl = !app.isPackaged ? parseDevServerUrl(process.env['ELECTRON_RENDERER_URL']) : null;

const rendererLocation: RendererLocation = devServerUrl
  ? { kind: 'dev', origin: new URL(devServerUrl).origin }
  : { kind: 'app' };

// Must run before `ready`: `app://` behaves like https (secure context, standard URL parsing).
protocol.registerSchemesAsPrivileged([
  { scheme: APP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

const csp = buildCsp({
  delivery: 'header',
  ...(rendererLocation.kind === 'dev' ? { devServerOrigin: rendererLocation.origin } : {}),
});

/** webContents ids of windows we created; IPC from anything else is rejected. */
const appWebContents = new Set<number>();

function isTrustedSender(event: IpcSenderEvent): boolean {
  const frame = event.senderFrame;
  if (!frame || frame.parent !== null) return false; // top-level frame only, no iframes
  if (!appWebContents.has(event.sender.id)) return false;
  if (frame !== event.sender.mainFrame) return false;
  return isTrustedRendererUrl(frame.url, rendererLocation);
}

/** `app.openExternal`: the only way a link leaves the app (B0-B01). */
const openExternalLink = createExternalLinkOpener<WebContents>({
  // Looked up at call time so e2e tests can replace them in main.
  openExternal: (url) => shell.openExternal(url),
  async confirm(host, url, sender) {
    const options: Electron.MessageBoxOptions = {
      type: 'question',
      buttons: ['Open in browser', 'Cancel'],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      title: APP_TITLE,
      message: `Open a link to ${host}?`,
      detail: `Rozgar will open this address in your web browser:\n\n${url.length > 300 ? `${url.slice(0, 299)}\u2026` : url}`,
    };
    // Modal to the requesting window (a sheet on macOS), never a free-floating dialog that can pop up
    // while the user works in another app (RetestB note 2). No window: refuse.
    const win = sender && !sender.isDestroyed() ? BrowserWindow.fromWebContents(sender) : null;
    if (!win || win.isDestroyed()) return false;
    const { response } = await dialog.showMessageBox(win, options);
    return response === 0;
  },
});

/** Packaged builds: no View menu (DevTools, reload); keep Edit/Window so shortcuts work (B0-B02). */
function installProductionMenu(): void {
  const template: MenuItemConstructorOptions[] =
    process.platform === 'darwin'
      ? [{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }]
      : [{ role: 'fileMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function hardenSession(ses: Session): void {
  // Deny every permission request (camera, mic, geolocation, notifications, ...).
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.setDevicePermissionHandler(() => false);
  // Defense in depth: also send the CSP as a header (the page carries it as a <meta> too).
  ses.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [csp],
      },
    });
  });
}

function hardenWebContents(contents: WebContents): void {
  // No in-app navigation and no new windows. Nothing opens externally from here: links go through
  // the explicit `app.openExternal` channel (B0-B01).
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.on('will-redirect', (event) => event.preventDefault());
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
}

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    title: APP_TITLE,
    width: 1200,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    show: false,
    backgroundColor: '#f7f6f2',
    webPreferences: {
      preload: join(mainDir, '../preload/index.cjs'),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      experimentalFeatures: false,
      navigateOnDragDrop: false,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });

  const id = win.webContents.id;
  appWebContents.add(id);
  win.on('closed', () => appWebContents.delete(id));
  // Keep the window title fixed regardless of document.title changes.
  win.on('page-title-updated', (event) => event.preventDefault());
  win.once('ready-to-show', () => win.show());
  win.webContents.on('did-finish-load', () => {
    // Node reports origin "null" for app://, so log scheme + host (never the path or query).
    const loaded = new URL(win.webContents.getURL());
    core?.log.info('renderer loaded', { origin: `${loaded.protocol}//${loaded.host}`, packaged: app.isPackaged });
  });

  void win.loadURL(rendererLocation.kind === 'dev' && devServerUrl ? devServerUrl : APP_INDEX_URL);
  return win;
}

/** Set once the security core has started (DB, secrets, settings, logger, HttpClient). */
let core: Core | null = null;

/** Handlers are looked up per call, so modules register into this map once the core is ready. */
const handlers: IpcHandlers = {
  'app.ping': () => 'pong' as const,
  'app.openExternal': ({ url }, { event }) => openExternalLink(url, event.sender),
};

/** Set by `data.wipe` before its first async step: every other channel then fails (B1-RB04). */
const wipeGate = createWipeGate();

const router = createIpcRouter({
  isTrustedSender,
  handlers: gateHandlers(handlers, wipeGate),
  onInternalError(channel, error) {
    // Never log payloads; only the channel and error type.
    const kind = error instanceof Error ? error.name : typeof error;
    if (core) core.log.error('ipc handler failed', { channel, kind });
    else console.error(`[ipc] ${channel} failed: ${kind}`);
  },
});

function registerCoreHandlers(c: Core): void {
  const log = c.log.child('ipc');
  registerSecretsHandlers(handlers, { secrets: toSecretsWriter(c.secrets), log });
  registerSettingsHandlers(handlers, { settings: c.settings, secrets: toSecretsWriter(c.secrets), log });
  // Wipe what exists today (SECURITY §4.12) after main's own confirmation, then restart into a
  // fresh, empty profile.
  const wipe = createWipeHandler<WebContents>({
    confirm: confirmWipe,
    gate: wipeGate,
    async clearSession() {
      const ses = session.defaultSession;
      await ses.clearStorageData();
      await ses.clearCache();
      await ses.clearAuthCache();
      await ses.clearCodeCaches({});
    },
    close() {
      c.close();
      core = null;
    },
    async wipe() {
      const removed = await wipeLocalData(c.paths, c.secrets, { keyWrapper: c.keyWrapper });
      log.warn('wipe done', { removed: removed.join(', ') });
      return removed;
    },
    restart() {
      // Looked up at call time so e2e tests can replace them in main.
      setImmediate(() => {
        app.relaunch();
        app.exit(0);
      });
    },
    log,
  });
  handlers['data.wipe'] = (_input, { event }) => wipe(event.sender);
}

/** Native wipe confirmation, modal to the requesting window; no window means cancel. */
async function confirmWipe(sender: WebContents, items: readonly string[]): Promise<boolean> {
  const win = sender && !sender.isDestroyed() ? BrowserWindow.fromWebContents(sender) : null;
  if (!win || win.isDestroyed()) return false;
  // `dialog` is looked up at call time so e2e tests can replace showMessageBox in main.
  const { response } = await dialog.showMessageBox(win, {
    type: 'warning',
    buttons: ['Delete everything', 'Cancel'],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
    title: APP_TITLE,
    message: 'Delete all Rozgar data on this computer?',
    detail: `This deletes:\n\n${items.map((i) => `• ${i}`).join('\n')}\n\nThis cannot be undone. Rozgar restarts with an empty profile.`,
  });
  return response === 0;
}

/**
 * Deletes the `<app> Safe Storage` keychain item on wipe (macOS, packaged only: an unpackaged run
 * shares the item name with a real install, and e2e runs use the mock keychain). No shell.
 */
function keychainDestroyer(): (() => Promise<boolean>) | undefined {
  if (process.platform !== 'darwin' || !app.isPackaged || app.commandLine.hasSwitch('use-mock-keychain')) return undefined;
  const service = `${app.getName()} Safe Storage`;
  return () =>
    new Promise<boolean>((resolve) => {
      execFile('/usr/bin/security', ['delete-generic-password', '-s', service, '-a', `${app.getName()} Key`], { timeout: 10_000, shell: false }, (err) =>
        resolve(!err),
      );
    });
}

/** Opens the encrypted DB etc. On failure: one clear dialog, then quit (never a crash loop). */
async function startCore(): Promise<boolean> {
  const destroyOsKey = keychainDestroyer();
  try {
    core = await initCore({
      userData: app.getPath('userData'),
      keyWrapper: createSafeStorageKeyWrapper(safeStorage, destroyOsKey ? { destroyOsKey } : {}),
      migrationsFolder: migrationsDir,
      version: app.getVersion(),
      consoleLog: !app.isPackaged,
    });
  } catch (err) {
    const { title, detail } = describeStartupError(err);
    dialog.showErrorBox(title, detail);
    app.exit(1);
    return false;
  }
  registerCoreHandlers(core);
  // Compile dirs left by a crash or a wipe hold the full resume .tex (contact details): remove them
  // all, with no age gate; the first compile waits for this (RetestB note 2). Namespaced by the
  // userData path so a second instance (other --user-data-dir) never sweeps ours (B1-RB2-07).
  const startupLog = core.log.child('resume');
  void startStartupTexSweep({ instanceKey: app.getPath('userData') }).then(
    (n) => {
      if (n > 0) startupLog.info('removed orphaned TeX temp dirs', { count: n });
    },
    () => undefined,
  );
  return true;
}

// Enforce the sandbox for every renderer, including any created later.
app.enableSandbox();

if (forbiddenSwitch) {
  console.error(`Rozgar: refusing to start with ${forbiddenSwitch} (not an allowed launch switch)`);
  app.exit(1);
} else if (forbiddenEnv) {
  console.error(`Rozgar: refusing to start with the ${forbiddenEnv} environment variable set`);
  try {
    // Drop the NODE_V8_COVERAGE collection so no coverage dump of this process is written.
    stopCoverage();
  } catch {
    // Not collecting.
  }
  app.exit(1);
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const [win] = BrowserWindow.getAllWindows();
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.on('web-contents-created', (_event, contents) => hardenWebContents(contents));

  void app.whenReady().then(async () => {
    hardenSession(session.defaultSession);
    // Production renderer: only files inside out/renderer, with the CSP header (B0-B03/B0-B04).
    session.defaultSession.protocol.handle(APP_SCHEME, createAppProtocolHandler({ rootDir: rendererDir, csp }));
    if (app.isPackaged) installProductionMenu();
    router.register(ipcMain);
    if (!(await startCore())) return;
    createMainWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
    });
  });

  app.on('will-quit', () => {
    core?.close();
    core = null;
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
