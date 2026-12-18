import { execFile } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { stopCoverage } from 'node:v8';
import {
  BrowserWindow,
  Menu,
  app,
  dialog,
  ipcMain,
  powerMonitor,
  protocol,
  safeStorage,
  session,
  shell,
  systemPreferences,
  utilityProcess,
  type MenuItemConstructorOptions,
  type Session,
  type WebContents,
} from 'electron';
import { createNoticeService, createNoticeStore, gmailNotRevokedNotice, registerNoticeHandlers, writePendingNotices } from './app-notices';
import { createApplicationRepo, createApplicationService, registerApplicationHandlers, type ApplicationService } from './applications';
import type { E2eSeams } from './applications/e2e-seams';
import { createQuestionRepo } from './applications/questions-repo';
import { createQuestionFetcher, questionHttp } from './sources/questions';
import { applyProfileDir, createApplyService, createBrowserHost, type ApplyService, type LaunchPersistent } from './apply';
import type { BrowserChannel } from './apply/browser';
import { createContentRepo, registerContentHandlers } from './content';
import { describeStartupError, initCore, moveAsideLocalData, wipeLocalData, type Core } from './db/bootstrap';
import { buildExportZip, collectExportSources, writeExportFile } from './db/export';
import { clearWipePending, createWipeGate, createWipeHandler, gateHandlers, markWipePending, resumePendingWipe, wipeGmail, wipePending } from './db/wipe';
import { createDiscoveryService, registerDiscoveryHandlers, type DiscoveryService } from './discovery';
import { createExternalLinkOpener } from './external-links';
import {
  GMAIL_TOKEN_FILE,
  clientCredentialsFromSecrets,
  createGmailService,
  createGmailTokenStore,
  registerGmailHandlers,
  settingsGmailStatus,
  type GmailService,
} from './gmail';
import { createIngestService, registerIngestHandlers } from './ingest';
import { createIpcRouter, IpcHandlerError, type IpcHandlers, type IpcSenderEvent } from './ipc/router';
import { registerWatchlistStubs } from './ipc/watchlist-stubs';
import { registerWatchlistHandlers } from './watchlist/handlers';
import { createWatchlistImporter } from './watchlist/import';
import { createWatchlistService } from './watchlist/service';
import { createKeyTester, registerKeyTestHandlers } from './keytest';
import { firstDisallowedSwitch, firstForbiddenEnv, switchName } from './launch-switches';
import { createLlmGateway, createLlmUsageStore, registerLlmHandlers } from './llm';
import { applyPrivateUmask, ensurePrivateDir } from './paths';
import { createProfileStore, registerProfileHandlers } from './profile';
import { createRetention, type Retention } from './retention';
import { application as applicationTable } from './db/schema';
import { eq } from 'drizzle-orm';
import { createAppProtocolHandler } from './protocol';
import { createReauthGate, createElectronReauthPrompter, electronWindowFor, reauthHandlers } from './reauth';
import { createDiscoveryRepos, createWatchlistRepos } from './repos';
import { createResumeService, sharedPdfHost } from './resume';
import { createScheduler, registerSetupHandlers, setupFinishedGate, type Scheduler } from './scheduler';
import { createScoringService, createSkillCacheRepo } from './scoring';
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
import { detectTexEngine, startStartupTexSweep } from './resume/compiler';
import { checkDiskEncryption, checkReadiness, findInstalledBrowser } from './readiness';
import { createTrackerSync, type TrackerSync } from './sync';
import { createTailoringService, redactionRulesFrom } from './tailoring';
import { createTrackerService } from './tracker';
import { closeSharedExcelHosts, electronUtilityForker } from './tracker/excel-host';
// M5-3: careers-page watcher.
import { watcherSetupGate } from './scheduler/setup';
import { createWatcherHttpClient, createWatcherScheduler, createWatcherService, createWatcherStore } from './watcher';
import { registerWatchlistAlertHandlers } from './watchlist/alerts-handlers';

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
/**
 * B4-B01: whether the shipped-build rules apply. Electron derives `app.isPackaged` from the
 * executable's file name, so it alone cannot decide: the production bundle (`__ROZGAR_E2E__` false,
 * see `./e2e-build.d.ts`) always applies them, whatever the binary is called; only the dev / e2e
 * bundle, run unpackaged, skips them. `app.isPackaged` stays as the second layer.
 */
const shippedRules = !__ROZGAR_E2E__ || app.isPackaged;
const forbiddenSwitch = shippedRules ? refusedPackagedSwitch() : undefined;
/** B1-RB2-05: env forms of refused switches / Node debug hooks (`./launch-switches.ts`). */
const forbiddenEnv = shippedRules && forbiddenSwitch === undefined ? firstForbiddenEnv(process.env) : undefined;
/** Only the dev / e2e bundle, run unpackaged, may use a dev server, and only on loopback. */
const devServerUrl = __ROZGAR_E2E__ && !shippedRules ? parseDevServerUrl(process.env['ELECTRON_RENDERER_URL']) : null;

/**
 * The dev / e2e bundle run unpackaged (`npm run dev`, tests) is a different app to macOS: its own
 * name, so its own "rozgar-dev Safe Storage" keychain item, and its own data folder. It can never read,
 * replace or delete the installed Rozgar's key or data (an unpackaged run once shared both).
 */
const DEV_APP_NAME = 'rozgar-dev';
if (!shippedRules) {
  app.setName(DEV_APP_NAME);
  if (!app.commandLine.hasSwitch('user-data-dir')) app.setPath('userData', join(app.getPath('appData'), DEV_APP_NAME));
}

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

/** Emitted on a window when the user chose to stay after the unsaved-edits prompt (B3-A12). */
const CLOSE_CANCELLED = 'rozgar-close-cancelled';
/** Emitted when the unsaved-edits prompt is shown (the quit then waits for the user). */
const CLOSE_ASKING = 'rozgar-close-asking';
/** A window that neither closes nor asks within this time at quit (hung renderer) is destroyed. */
const QUIT_CLOSE_MS = 5_000;

/**
 * B3-A12: the renderer blocks `beforeunload` while a screen has unsaved edits (router guard). On a
 * window close (or quit) ask, modal to the window, like the other native confirmations; "Leave"
 * destroys the window (no second prompt). Reloads (dev / e2e only) go ahead as before.
 */
function guardUnsavedClose(win: BrowserWindow): void {
  let closing = false;
  win.on('close', () => {
    closing = true;
  });
  win.webContents.on('will-prevent-unload', (event) => {
    if (!closing) {
      event.preventDefault(); // not a close: let the reload happen
      return;
    }
    closing = false; // this close is cancelled; it goes on only if the user says so
    win.emit(CLOSE_ASKING);
    // `dialog` is looked up at call time so e2e tests can replace showMessageBox in main.
    void dialog
      .showMessageBox(win, {
        type: 'warning',
        buttons: ['Leave and discard changes', 'Stay in Rozgar'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
        title: APP_TITLE,
        message: 'Leave without saving?',
        detail: 'You have changes in Rozgar that are not saved yet. If you close now, they are lost.',
      })
      .then(
        ({ response }) => {
          if (win.isDestroyed()) return;
          if (response === 0) win.destroy();
          else win.emit(CLOSE_CANCELLED);
        },
        () => {
          if (!win.isDestroyed()) win.emit(CLOSE_CANCELLED);
        },
      );
  });
}

/** Closes every window before a quit; false when the user chose to stay (unsaved edits, B3-A12). */
function closeWindowsForQuit(): Promise<boolean> {
  const wins = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed());
  return Promise.all(
    wins.map(
      (w) =>
        new Promise<boolean>((resolve) => {
          const emitter = w as unknown as NodeJS.EventEmitter;
          const timer = setTimeout(() => {
            if (!w.isDestroyed()) w.destroy();
          }, QUIT_CLOSE_MS);
          const done = (closed: boolean) => {
            clearTimeout(timer);
            emitter.off('closed', onClosed);
            emitter.off(CLOSE_CANCELLED, onCancelled);
            emitter.off(CLOSE_ASKING, onAsking);
            resolve(closed);
          };
          const onClosed = () => done(true);
          const onCancelled = () => done(false);
          const onAsking = () => clearTimeout(timer);
          emitter.once('closed', onClosed);
          emitter.once(CLOSE_CANCELLED, onCancelled);
          emitter.on(CLOSE_ASKING, onAsking);
          w.close();
        }),
    ),
  ).then((all) => all.every(Boolean));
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
      devTools: !shippedRules,
    },
  });

  const id = win.webContents.id;
  appWebContents.add(id);
  win.on('closed', () => appWebContents.delete(id));
  // Keep the window title fixed regardless of document.title changes.
  win.on('page-title-updated', (event) => event.preventDefault());
  win.once('ready-to-show', () => win.show());
  guardUnsavedClose(win);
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

/**
 * Re-auth (M2-4) for replacing/clearing keys, Gmail connect/disconnect, wipe and turning cloud AI on.
 * `systemPreferences` and `dialog` are read at call time, so e2e specs can stub Touch ID in main.
 */
const reauthGate = createReauthGate<WebContents>({
  prompt: createElectronReauthPrompter({
    systemPreferences,
    dialog,
    windowFor: electronWindowFor((wc: WebContents) => BrowserWindow.fromWebContents(wc)),
  }),
  senderAlive: (wc) => !wc.isDestroyed() && BrowserWindow.fromWebContents(wc) !== null,
});

const router = createIpcRouter({
  isTrustedSender,
  handlers: gateHandlers(
    reauthHandlers(handlers, reauthGate, {
      secretConfigured: (name) => core?.secrets.has(name) ?? false,
      currentSettings: () => {
        if (!core) throw new Error('core not started');
        return core.settings.get();
      },
    }),
    wipeGate,
  ),
  onInternalError(channel, error) {
    // Never log payloads; only the channel and error type.
    const kind = error instanceof Error ? error.name : typeof error;
    if (core) core.log.error('ipc handler failed', { channel, kind });
    else console.error(`[ipc] ${channel} failed: ${kind}`);
  },
});

/** The long-lived services started after the core (see `startServices`). */
interface Services {
  scheduler: Scheduler;
  discovery: DiscoveryService;
  applications: ApplicationService;
  apply: ApplyService;
  gmail: GmailService;
  sync: TrackerSync;
  retention: Retention;
  /** Discovery is pointless before the master resume exists (nothing to score against). */
  hasMasterResume: () => boolean;
}
let services: Services | null = null;
/** M5-3: stops the careers-page watcher's scheduler and cancels its run (set by its block in startServices). */
let stopWatcher: (() => void) | null = null;
let stopping: Promise<void> | null = null;
/** Settles when a confirmed wipe has finished deleting (or failed); null when none runs (B4-B06). */
let wipeWork: Promise<void> | null = null;
/** The SIGTERM / SIGINT being handled, if any. */
let shutdownSignal: NodeJS.Signals | null = null;

/** The app window's renderer (for dialogs that must be modal to it). */
function mainWebContents(): WebContents | null {
  const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && appWebContents.has(w.webContents.id));
  return win?.webContents ?? null;
}

/** Native open dialog modal to the requesting window; null when cancelled or there is no window. */
async function chooseFile(sender: WebContents | null, options: Electron.OpenDialogOptions): Promise<string | null> {
  const win = sender && !sender.isDestroyed() ? BrowserWindow.fromWebContents(sender) : null;
  if (!win || win.isDestroyed()) return null;
  // Looked up at call time so e2e tests can replace showOpenDialog in main.
  const r = await dialog.showOpenDialog(win, options);
  return r.canceled ? null : (r.filePaths[0] ?? null);
}

function registerCoreHandlers(c: Core): void {
  const log = c.log.child('ipc');
  // M5-0: NOT_IMPLEMENTED placeholders; the watchlist and watcher blocks (M5-1, M5-3) replace them.
  registerWatchlistStubs(handlers);
  registerSecretsHandlers(handlers, { secrets: toSecretsWriter(c.secrets), log });
  // Re-registered with the Gmail status once Gmail has started (startServices).
  registerSettingsHandlers(handlers, { settings: c.settings, secrets: toSecretsWriter(c.secrets), secretsLastUsed: () => c.secrets.lastUsed(), log });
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
    markPending() {
      // B4-B06: if the process ends before the files are gone, the next start finishes the wipe.
      if (!markWipePending(c.paths.userData)) log.warn('wipe: pending marker not written');
    },
    track(work) {
      wipeWork = work;
    },
    close() {
      // Stop the services first (scheduler, prepares, browser, tracker process); `wipe` awaits it.
      void stopServices();
      c.close();
      core = null;
    },
    async wipe() {
      await stopServices();
      // Revoke the Gmail token at Google before the local copy goes (never throws). Whether Google
      // confirmed goes back to the caller (B2-R08); never connected counts as revoked. Services that
      // never started cannot revoke: a token file then reports false (B2-F08).
      const gmailRevoked = await wipeGmail(services?.gmail, join(c.paths.userData, GMAIL_TOKEN_FILE));
      // The Rozgar browser profile (job-site cookies); the userData sweep below would also remove it.
      rmSync(applyProfileDir(c.paths.userData), { recursive: true, force: true, maxRetries: 2 });
      const removed = await wipeLocalData(c.paths, c.secrets, { keyWrapper: c.keyWrapper });
      // B2-12: the DB is gone, so the "remove access in your Google Account" notice waits in a small
      // file for the next start (`app.notices`).
      if (!gmailRevoked && !writePendingNotices(c.paths.userData, [gmailNotRevokedNotice(new Date())])) log.warn('gmail notice not saved');
      reauthGate.clearGrace();
      log.warn('wipe done', { removed: removed.join(', '), gmailRevoked });
      return { gmailRevoked };
    },
    restart() {
      // A SIGTERM / SIGINT that waited for this wipe exits by itself: no relaunch (B4-B06).
      if (shutdownSignal !== null) return;
      // Looked up at call time so e2e tests can replace them in main.
      setImmediate(() => {
        if (shutdownSignal !== null) return;
        app.relaunch();
        app.exit(0);
      });
    },
    log,
  });
  handlers['data.wipe'] = (_input, { event }) => wipe(event.sender);
}

/**
 * Starts every module after the core, one block per module, in dependency order (docs/loop/M2/
 * NOTES-wiring.md): profile → LLM gateway → content + scoring → tailoring → tracker → Gmail → key
 * tests → ingestion → applications + apply → tracker sync → discovery + scheduler. Handlers are
 * looked up per call, so a module registers when it is ready.
 */
async function startServices(c: Core): Promise<boolean> {
  const log = c.log;
  const userData = c.paths.userData;
  let seams: E2eSeams | null = null;
  // B4-B01: compiled out of the production bundle (the loader module is not even in it).
  if (__ROZGAR_E2E__ && !shippedRules) {
    try {
      const { loadE2eSeams } = await import('./applications/e2e-seams');
      seams = await loadE2eSeams(app.isPackaged, process.env, userData);
      if (seams) log.warn('e2e seams loaded (unpackaged test run)');
    } catch (err) {
      log.error('e2e seams failed to load', { error: err });
    }
  }
  const http = seams?.http ?? c.http;

  try {
    // Profile (structured answers; every field encrypted with the field key).
    const profile = createProfileStore({ orm: c.db.orm, cipher: c.fieldCipher, log });
    registerProfileHandlers(handlers, { profile, log });

    // LLM gateway: provider per task from settings; the user's own values redacted for the cloud.
    const usage = createLlmUsageStore(c.db.orm);
    const gateway = createLlmGateway({
      getAiSettings: () => c.settings.get().ai,
      getSecretForUse: (name) => c.secrets.getForUse(name),
      getRedactionRules: redactionRulesFrom(() => profile.get()),
      recordUsage: (row) => usage.record(row),
      http,
      appVersion: app.getVersion(),
      ...(seams?.llmProviders ? { providers: seams.llmProviders } : {}),
      log,
    });

    // Content pool + match scoring.
    const content = createContentRepo(c.db.orm);
    const scoring = createScoringService({
      gateway,
      content,
      cache: createSkillCacheRepo(c.db.orm),
      log,
      // A local model (Ollama) scores one job at a time, to keep GPU load down.
      concurrency: () => (c.settings.get().ai.providerByTask.score === 'ollama' ? 1 : 4),
    });
    registerContentHandlers(handlers, {
      repo: content,
      chooseTexFile: () =>
        chooseFile(mainWebContents(), { title: 'Import your master resume', properties: ['openFile'], filters: [{ name: 'LaTeX', extensions: ['tex'] }] }),
      onChanged: () => {
        scoring.invalidate();
        startSchedulerWhenReady();
      },
      log,
    });

    // Repositories shared by tailoring previews, discovery and applications.
    const appRepo = createApplicationRepo(c.db.orm, c.fieldCipher);
    const repos = createDiscoveryRepos(c.db.orm);
    // M3-0a: screening questions captured before prepare (and shown with the draft).
    const questionRepo = createQuestionRepo(c.db.orm);

    // Tailoring (tailor, grounding, render + ATS, cover letter, answers) and AI usage / previews.
    const tailoring = createTailoringService({
      gateway,
      content,
      resume: createResumeService(),
      scoring,
      getProfile: () => profile.get(),
      getApplicationContext: (id) => {
        const a = appRepo.get(id);
        const job = a ? repos.jobs.get(a.jobId) : null;
        return job && a ? { job, questions: questionRepo.list(a.id) } : null;
      },
      log,
    });
    registerLlmHandlers(handlers, { gateway, usage, buildRequest: (input) => tailoring.buildRequest(input), log });

    // Tracker: ExcelJS only ever runs in an Electron utility process (B2-02).
    const tracker = createTrackerService({
      getFolder: () => c.settings.get().tracker.folder,
      log,
      excelWorker: {
        fork: electronUtilityForker({
          utilityProcess: { fork: (modulePath, args, options) => utilityProcess.fork(modulePath, args, options) },
          getAppMetrics: () => app.getAppMetrics(),
        }),
      },
    });

    // Gmail (drafts only), then settings with its status.
    const gmail = createGmailService({
      http,
      store: createGmailTokenStore(join(userData, GMAIL_TOKEN_FILE), c.keyWrapper),
      clientCredentials: clientCredentialsFromSecrets(c.secrets),
      // Looked up at call time so e2e tests can replace it in main.
      openExternal: (url) => shell.openExternal(url),
      log,
    });
    await gmail.init();
    // M3-5: a disconnect Google did not confirm raises the "remove access in your Google Account"
    // notice (`notices` is created below; the handler only runs after start-up).
    registerGmailHandlers(handlers, { gmail, log, onNotRevoked: () => notices.gmailNotRevoked() });
    registerSettingsHandlers(handlers, {
      settings: c.settings,
      secrets: toSecretsWriter(c.secrets),
      gmailStatus: settingsGmailStatus(gmail),
      // M4-1 (B3-05 / B3-06): last use per key; the tracker sync (created below) reports its last read.
      secretsLastUsed: () => c.secrets.lastUsed(),
      trackerStatus: () => ({ lastSyncedAt: services?.sync.lastSyncedAt() ?? null }),
      log,
    });

    // "Test connection" for saved keys.
    // M4-1 (B3-05): a test counts as a use only when it passed, so the tester decrypts without marking.
    registerKeyTestHandlers(handlers, { tester: createKeyTester({ secrets: { getForUse: (name) => c.secrets.getForUse(name, { markUsed: false }) }, http, log }) });
    const keyTest = handlers['secrets.test']!;
    handlers['secrets.test'] = async (input, ctx) => {
      const result = await keyTest(input, ctx);
      if (result.ok) c.secrets.markUsed(input.name);
      return result;
    };

    // Ingestion (GitHub, portfolio, text files).
    const ingest = createIngestService({ http, content, githubToken: () => c.secrets.getForUse('github_token'), log });
    registerIngestHandlers(handlers, {
      service: ingest,
      chooseTextFile: () =>
        chooseFile(mainWebContents(), { title: 'Import a text file', properties: ['openFile'], filters: [{ name: 'Text', extensions: ['txt', 'md'] }] }),
    });

    // Applications + apply orchestrator (never clicks Submit; Gmail drafts only).
    const artifactsDir = join(userData, 'artifacts');
    ensurePrivateDir(artifactsDir);
    const letterResume = createResumeService();
    const applications = createApplicationService({
      repo: appRepo,
      jobs: repos.jobs,
      tailoring,
      getProfile: () => profile.get(),
      tracker,
      settings: c.settings,
      artifactsDir,
      gmail,
      // Cover-letter PDF (M3-0b): fixed letter layout under the master's preamble/header, sandboxed
      // compile, ATS check; stored only when it passed.
      buildLetterPdf: async (letter) => {
        const stored = content.getTemplate();
        if (!stored) return null;
        const built = await letterResume.buildLetter(stored.template, content.list(), letter);
        return built.ok ? { ok: true as const, pdf: built.pdf, report: built.report } : { ok: false as const };
      },
      // No push event (B2-07): the application stays `filled` and the renderer polls
      // `applications.pendingConfirmations`; "yes" = markApplied, "no" = dismissConfirmation.
      notifyUnconfirmed: (id, reason) => log.info('submit not confirmed; the UI must ask', { applicationId: id, reason }),
      // M3-0a: read the posting's form questions before prepare (Greenhouse/Ashby/Lever hosts only).
      questionsFor: createQuestionFetcher({ http: questionHttp(http), log }),
      questions: questionRepo,
      // B3-A07: the checked resume / letter PDF in the OS viewer. Looked up at call time so e2e tests can replace it in main.
      openPath: (path) => shell.openPath(path),
      log,
    });
    const preferred: BrowserChannel = c.settings.get().apply.browser;
    const baseLaunch: LaunchPersistent = async (dir, options) => (await import('playwright-core')).chromium.launchPersistentContext(dir, options);
    const browser = createBrowserHost({
      userData,
      channels: preferred === 'msedge' ? ['msedge', 'chrome'] : ['chrome', 'msedge'],
      ...(seams?.wrapBrowserLaunch ? { launch: seams.wrapBrowserLaunch(baseLaunch) } : {}),
    });
    const apply = createApplyService({
      loadForFill: (jobId) => applications.loadForFill(jobId),
      markFilled: (id) => applications.markFilled(id),
      markApplied: (id) => applications.markApplied(id),
      onUnconfirmed: (id, reason) => applications.onUnconfirmed(id, reason),
      onWatchUnfilled: (id) => applications.watchUnfilled(id),
      openExternal: (url) => openExternalLink(url, mainWebContents() ?? undefined),
      createEmailDraft: (ctx) => applications.createEmailDraft(ctx),
      browser,
      artifactsDir,
      ...(seams?.confirmation ? { confirmation: seams.confirmation } : {}),
      log,
    });
    registerApplicationHandlers(handlers, { applications, apply });

    // App notices (M3-0b): wipe leftovers (Gmail not revoked), tracker in a cloud folder or re-saved
    // as Numbers, closed postings with an open application. `app.notices` / `app.dismissNotice`.
    const noticeStore = createNoticeStore({ orm: c.db.orm, userData, log });
    const imported = noticeStore.importPending();
    if (imported > 0) log.info('notices from before the restart', { count: imported });
    const notices = createNoticeService({
      store: noticeStore,
      openApplicationJobs: (jobIds) => {
        const wanted = new Set(jobIds);
        return appRepo
          .list(['queued', 'prepared', 'filled'])
          .filter((i) => wanted.has(i.application.jobId))
          .map((i) => ({ jobId: i.application.jobId, title: i.jobTitle, company: i.companyName }));
      },
    });
    registerNoticeHandlers(handlers, { notices });
    let trackerCheckedAt = 0;
    const checkTrackerNotices = (force = false) => {
      if (!force && Date.now() - trackerCheckedAt < 30_000) return;
      trackerCheckedAt = Date.now();
      try {
        notices.checkTracker(c.settings.get().tracker.folder);
      } catch (err) {
        log.warn('tracker notice check failed', { error: err });
      }
    };
    checkTrackerNotices(true);
    c.settings.onChange(() => checkTrackerNotices(true));
    // M3-5 (`npm run dev` readiness): a missing TeX engine or Chrome/Edge gets an actionable notice.
    void checkReadiness({
      hasTex: async () => (await detectTexEngine()) !== null,
      hasBrowser: () => findInstalledBrowser(process.platform, process.env, app.getPath('home')) !== null,
      notices: noticeStore,
    }).then((r) => {
      if (!r.tex || !r.browser) log.warn('readiness', { tex: r.tex, browser: r.browser });
    });
    // B4-05 (SECURITY §4.1): a one-time notice recommending FileVault when macOS reports it off.
    // e2e build only (compiled out of the shipped app): CI runners have FileVault off, so the harness
    // answers for `fdesetup` unless a spec clears ROZGAR_E2E_FDESETUP to test the real probe.
    const e2eFdesetup = __ROZGAR_E2E__ && !shippedRules ? process.env['ROZGAR_E2E_FDESETUP'] : undefined;
    void checkDiskEncryption({
      platform: process.platform,
      fdesetupStatus: () =>
        e2eFdesetup ? Promise.resolve(e2eFdesetup) : new Promise<string>((resolve, reject) => {
          execFile('/usr/bin/fdesetup', ['status'], { timeout: 5_000, shell: false, encoding: 'utf8' }, (err, stdout) =>
            err ? reject(new Error(err.message)) : resolve(stdout),
          );
        }),
      notices: noticeStore,
    }).then((state) => {
      if (state !== 'on') log.info('disk encryption', { state });
    });
    app.on('browser-window-focus', () => {
      if (!stopping) checkTrackerNotices();
    });

    // `data.export` (M3-0b): native save dialog in main; a zip of the user's data, never keys or tokens.
    handlers['data.export'] = async (_input, { event }) => {
      const sender = event.sender;
      const win = sender && !sender.isDestroyed() ? BrowserWindow.fromWebContents(sender) : null;
      if (!win || win.isDestroyed()) return null;
      const day = new Date().toISOString().slice(0, 10);
      // `dialog` is looked up at call time so e2e tests can replace showSaveDialog in main.
      const r = await dialog.showSaveDialog(win, {
        title: 'Export your Rozgar data',
        defaultPath: join(app.getPath('downloads'), `Rozgar export ${day}.zip`),
        filters: [{ name: 'Zip archive', extensions: ['zip'] }],
        properties: ['createDirectory', 'showOverwriteConfirmation'],
      });
      if (r.canceled || !r.filePath) return null;
      const target = r.filePath.toLowerCase().endsWith('.zip') ? r.filePath : `${r.filePath}.zip`;
      const watchRepos = createWatchlistRepos(c.db.orm);
      const zip = buildExportZip(
        collectExportSources({
          appVersion: app.getVersion(),
          settings: c.settings,
          profile,
          content,
          applications: appRepo,
          jobs: repos.jobs,
          artifactsDir,
          // M5-0: the company watchlist (companies, alerts, import history).
          watchlist: { companies: repos.companies, alerts: watchRepos.alerts, imports: watchRepos.imports },
        }),
      );
      try {
        writeExportFile(target, zip);
      } catch {
        throw new IpcHandlerError('The export could not be saved there. Choose another folder.');
      }
      log.info('data exported', { bytes: zip.byteLength });
      return { path: target };
    };

    // Tracker sync (pending appends + read-back) and the folder picker that creates Tracker.xlsx.
    const sync = createTrackerSync({
      repo: appRepo,
      appendToTracker: (id) => applications.appendToTracker(id),
      tracker,
      configured: () => c.settings.get().tracker.folder !== null,
      log,
    });
    handlers['settings.chooseTrackerFolder'] = async (_input, { event }) => {
      const folder = await chooseFile(event.sender, { title: 'Choose the folder for Tracker.xlsx', properties: ['openDirectory', 'createDirectory'] });
      if (folder === null) return null;
      c.settings.setTrackerFolder(folder);
      const ensured = await tracker.ensureWorkbook();
      if (!ensured.ok) log.warn('tracker not created', { reason: ensured.reason });
      void sync.sync('manual');
      return { folder };
    };

    // Discovery + scheduler; every run also syncs the tracker (SYSTEM_DESIGN §3.4).
    const discovery = createDiscoveryService({
      repos,
      settings: c.settings,
      secrets: c.secrets,
      http,
      scoreJobs: (jobs, options) => scoring.scoreJobs(jobs, options),
      // B2-04: a closed posting with an open application gets a notice (warn, never block).
      onJobsClosed: (ids) => notices.jobsClosed(ids),
      log,
    });
    const scheduler = createScheduler({
      // B3-A04 / B4-01: no scheduled or catch-up run until the first-run setup is done: the master
      // resume is imported and the user clicked "Finish setup" (`app.finishSetup`), or, for profiles
      // set up before M4, started a first search.
      ready: setupFinishedGate({ settings: c.settings, hasMasterResume: () => content.getTemplate() !== null, lastDiscoveryStartedAt: () => discovery.lastStartedAt() }),
      discovery: {
        start(trigger, options) {
          const started = discovery.start(trigger, options);
          if (started.started) void sync.sync('discovery');
          return started;
        },
        cancel: () => discovery.cancel(),
        isRunning: () => discovery.isRunning(),
        lastStartedAt: () => discovery.lastStartedAt(),
      },
      settings: c.settings,
      powerMonitor,
      log,
    });
    registerDiscoveryHandlers(handlers, { discovery, scheduler, jobs: repos.jobs });
    registerSetupHandlers(handlers, { settings: c.settings, log });

    // Company watchlist (M5-1): spreadsheet import (preview, then commit), the watchlist table, edits
    // and the one nav summary (its lastRunAt is the watcher's, with the restart fallback; B5-A01).
    // Main shows the open dialog; ExcelJS runs only in a utility process (B2-02).
    {
      const watchRepos = createWatchlistRepos(c.db.orm);
      const importer = createWatchlistImporter({
        orm: c.db.orm,
        companies: repos.companies,
        imports: watchRepos.imports,
        log,
        excelWorker: {
          fork: electronUtilityForker({
            utilityProcess: { fork: (modulePath, args, options) => utilityProcess.fork(modulePath, args, options) },
            getAppMetrics: () => app.getAppMetrics(),
          }),
        },
      });
      const watchlist = createWatchlistService({ orm: c.db.orm, companies: repos.companies, repos: watchRepos, lastWatcherRunAt: () => watcher.lastRunAt() });
      registerWatchlistHandlers(handlers, {
        importer,
        service: watchlist,
        pickFile: (sender) =>
          chooseFile(sender, {
            title: 'Import companies to watch',
            properties: ['openFile'],
            filters: [{ name: 'Spreadsheets', extensions: ['xlsx', 'csv', 'tsv'] }],
          }),
        log,
      });

      // M5-3: careers-page change watcher (change alerts only). Its own client allows no host until a
      // request adds one page's host; scheduled every `watchlist.pageCheckIntervalHours` after the
      // first-run setup. Alert channels, `checkNow` and `openPage`; dismissing the last unread alert
      // resolves the watcher's notice (B5-A12).
      const watcherStore = createWatcherStore(c.db.orm);
      const watcher = createWatcherService({
        store: watcherStore,
        repos: watchRepos,
        http: seams?.http ?? createWatcherHttpClient({ version: app.getVersion(), log: log.child('net') }),
        settings: c.settings,
        notices: noticeStore,
        log,
      });
      const watcherScheduler = createWatcherScheduler({
        watcher,
        settings: c.settings,
        ready: watcherSetupGate({ settings: c.settings, hasMasterResume: () => content.getTemplate() !== null, lastDiscoveryStartedAt: () => discovery.lastStartedAt() }),
        powerMonitor,
        log,
      });
      registerWatchlistAlertHandlers(handlers, {
        alerts: watchRepos.alerts,
        watcher,
        store: watcherStore,
        notices: noticeStore,
        openExternal: (url, sender) => openExternalLink(url, sender),
      });
      watcherScheduler.start();
      stopWatcher = () => watcherScheduler.stop();
    }

    // Artifact retention (M4-1, SECURITY §4.1): generated files older than the setting, now and daily.
    const retention = createRetention({
      artifactsDir,
      retentionDays: () => c.settings.get().data.artifactRetentionDays,
      lookup: (id) =>
        c.db.orm.select({ status: applicationTable.status, updatedAt: applicationTable.updatedAt }).from(applicationTable).where(eq(applicationTable.id, id)).get() ?? null,
      log,
    });

    services = { scheduler, discovery, applications, apply, gmail, sync, retention, hasMasterResume: () => content.getTemplate() !== null };
    seams?.ready?.({ applications, apply, tracker, sync, discovery, scheduler, gmail, profile, content, settings: c.settings, browser, notices, appRepo, jobs: repos.jobs });
    log.info('services started');
    retention.start();
    // The daily retention pass and a pending trailing tracker sync (B3-X02) are cancelled by
    // stopServices(), the one shutdown path of quit, wipe and SIGTERM/SIGINT (B4-B05).
    return true;
  } catch (err) {
    log.error('services failed to start', { error: err });
    dialog.showErrorBox('Rozgar could not start', 'Part of Rozgar failed to start. Details are in the log file.');
    app.exit(1);
    return false;
  }
}

let windowShown = false;
let schedulerStarted = false;

/**
 * Arms the scheduler (which catches up a missed slot right away) once the app window is up and the
 * master resume has been imported; until then a run has nothing to score against. Manual runs
 * (`discovery.runNow`) work regardless.
 */
function startSchedulerWhenReady(): void {
  if (schedulerStarted || !windowShown || !services || stopping || !services.hasMasterResume()) return;
  schedulerStarted = true;
  services.scheduler.start();
}

/** After the first window: arm the scheduler, sync the tracker now and on every app focus. */
function afterWindow(): void {
  if (!services) return;
  windowShown = true;
  startSchedulerWhenReady();
  void services.sync.sync('startup');
  app.on('browser-window-focus', () => {
    if (services && !stopping) void services.sync.sync('focus');
  });
}

/** Shutdown (quit and wipe), once: scheduler → prepares → browser + watchers → tracker process. */
function stopServices(): Promise<void> {
  if (stopping) return stopping;
  const s = services;
  const bounded = (p: Promise<unknown>, ms: number) =>
    Promise.race([p.then(() => undefined, () => undefined), new Promise<void>((resolve) => setTimeout(resolve, ms).unref())]);
  stopping = (async () => {
    if (!s) return;
    // B4-B05: first the timers that would start new work (the daily retention pass, a trailing
    // tracker sync, the scheduler), so nothing runs against a closing tracker host or a closed or
    // deleted DB.
    for (const stop of [() => s.retention.stop(), () => s.sync.dispose(), () => s.scheduler.stop(), () => stopWatcher?.()]) {
      try {
        stop();
      } catch {
        // Keep shutting down.
      }
    }
    s.applications.dispose();
    await bounded(s.apply.dispose(), 5_000);
    await bounded(closeSharedExcelHosts(), 5_000);
    await bounded(sharedPdfHost().close(), 2_000);
  })();
  return stopping;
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

const START_FRESH_NOTE =
  'Start fresh moves your current Rozgar data into a backup folder next to it (nothing is deleted) and runs the first-time setup again.';

/**
 * The saved data can't be opened with the key now in the keychain: Quit (default) or Start fresh,
 * confirmed a second time. Start fresh moves userData aside (`moveAsideLocalData`) and relaunches.
 * Returns true when the app is relaunching. `dialog` is looked up at call time (e2e replaces it).
 */
async function offerStartFresh(title: string, detail: string, userData: string): Promise<boolean> {
  const full = detail.includes('Start fresh') ? detail : `${detail}\n\n${START_FRESH_NOTE}`;
  const first = await dialog.showMessageBox({ type: 'error', title, message: title, detail: full, buttons: ['Quit', 'Start fresh…'], defaultId: 0, cancelId: 0, noLink: true });
  if (first.response !== 1) return false;
  const sure = await dialog.showMessageBox({
    type: 'warning',
    title: 'Start fresh?',
    message: 'Start fresh?',
    detail:
      'Your current Rozgar data (applications, imported resume content, settings and saved keys) is moved into a backup folder and stays unreadable unless the old keychain item comes back. ' +
      'You will set Rozgar up again and import your resume again. Your resume file and Tracker.xlsx are not touched.',
    buttons: ['Cancel', 'Start fresh'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  });
  if (sure.response !== 1) return false;
  try {
    const dest = moveAsideLocalData(userData);
    console.error(`Rozgar: unreadable data moved to ${dest}`);
  } catch {
    dialog.showErrorBox(title, 'Rozgar could not move the old data aside, so nothing was changed. Quit any other copy of Rozgar and try again.');
    return false;
  }
  app.relaunch();
  app.exit(0);
  return true;
}

/** Opens the encrypted DB etc. On failure: one clear dialog, then quit (never a crash loop). */
async function startCore(): Promise<boolean> {
  const destroyOsKey = keychainDestroyer();
  const userData = app.getPath('userData');
  // B4-B06: a confirmed wipe that did not finish (the process ended half-way) is finished first.
  let resumed: Awaited<ReturnType<typeof resumePendingWipe>> | null = null;
  if (wipePending(userData)) {
    try {
      const ses = session.defaultSession;
      await ses.clearStorageData();
      await ses.clearCache();
    } catch {
      // Files are deleted below either way.
    }
    resumed = await resumePendingWipe(userData, { gmailTokenFile: join(userData, GMAIL_TOKEN_FILE), ...(destroyOsKey ? { destroyOsKey } : {}) });
    if (resumed.gmailTokenDeleted) writePendingNotices(userData, [gmailNotRevokedNotice(new Date())]);
    clearWipePending(userData);
  }
  try {
    core = await initCore({
      userData,
      keyWrapper: createSafeStorageKeyWrapper(safeStorage, destroyOsKey ? { destroyOsKey } : {}),
      migrationsFolder: migrationsDir,
      version: app.getVersion(),
      consoleLog: !shippedRules,
    });
  } catch (err) {
    const { title, detail, startFresh } = describeStartupError(err);
    if (startFresh && (await offerStartFresh(title, detail, userData))) return false;
    if (!startFresh) dialog.showErrorBox(title, detail);
    app.exit(1);
    return false;
  }
  if (resumed) core.log.warn('unfinished wipe completed at start-up', { removed: resumed.removed.join(', ') });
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
    if (shippedRules) installProductionMenu();
    router.register(ipcMain);
    if (!(await startCore())) return;
    if (!(await startServices(core!))) return;
    createMainWindow();
    afterWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
    });
  });

  // Shutdown: stop the scheduler, cancel prepares, close the Rozgar browser (stops confirmation
  // watchers), finish and close the tracker process, then close the DB. Bounded, so quitting never
  // hangs on a stuck browser.
  let quitting = false;
  let closingForQuit = false;
  app.on('before-quit', (event) => {
    if (quitting || !services) return;
    event.preventDefault();
    if (closingForQuit) return;
    // B3-A12: close the windows first, so "Stay" (unsaved edits) cancels the quit before anything stops.
    closingForQuit = true;
    void closeWindowsForQuit().then((closed) => {
      closingForQuit = false;
      if (!closed) return;
      quitting = true;
      void stopServices().finally(() => app.quit());
    });
  });

  app.on('will-quit', () => {
    core?.close();
    core = null;
  });

  // M4-2 (B2-09 / B2-FA04): Rozgar never restores windows from macOS saved state. Without this, after
  // a launch that ended abnormally AppKit shows a modal "reopen windows?" alert before the app
  // finishes launching: start-up stalls there and the signals below are never handled. Registered
  // (lowest-priority defaults domain) before AppKit reads it, i.e. before ready.
  if (process.platform === 'darwin') systemPreferences.registerDefaults({ ApplePersistenceIgnoreState: true, NSQuitAlwaysKeepsWindows: false });

  // B2-09: SIGTERM / SIGINT (kill, logout, Ctrl+C in a terminal) shut down like Quit, minus the
  // unsaved-changes prompt (nobody is there to answer it): windows go, then the scheduler, prepares,
  // browser and tracker process stop, then the DB closes and the app exits 0. A hard-exit timer
  // bounds it; a second signal exits at once.
  // Longer than stopServices' own bounds (5 + 5 + 2 s), so the fallback only catches a real hang.
  const SIGNAL_EXIT_MS = 15_000;
  const onShutdownSignal = (signal: NodeJS.Signals): void => {
    if (shutdownSignal !== null) {
      app.exit(1);
      return;
    }
    shutdownSignal = signal;
    quitting = true;
    core?.log.warn('shutdown signal', { signal });
    const hardExit = setTimeout(() => {
      core?.log.error('shutdown timed out', { signal, ms: SIGNAL_EXIT_MS });
      app.exit(1);
    }, SIGNAL_EXIT_MS);
    // B4-B06: a confirmed wipe in progress finishes first, bounded by the timer above (if the timer
    // wins, the wipe's pending marker makes the next start finish it); it then does not relaunch.
    const wipeDone = wipeWork;
    if (wipeDone) console.error(`Rozgar: ${signal} during a wipe; exiting when it is done`);
    else for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.destroy();
    void (wipeDone ?? Promise.resolve())
      .then(() => stopServices())
      .finally(() => {
        clearTimeout(hardExit);
        core?.log.info('shutdown complete', { signal });
        core?.close();
        core = null;
        app.exit(0);
      });
  };
  // Before ready nothing has started (no DB, no services): a signal just exits. Electron installs its
  // own SIGTERM/SIGINT/SIGHUP handlers while it starts (a plain `app.quit()`, which waits on the
  // unsaved-changes prompt and is ignored before ready), so once ready the early handlers are removed
  // (libuv drops its OS handler with the last listener) and the shutdown handlers are added, which
  // installs Node's OS handler again over Electron's.
  const onEarlySignal = (signal: NodeJS.Signals): void => {
    if (app.isReady()) return;
    console.error(`Rozgar: ${signal} before start-up finished; exiting`);
    app.exit(0);
  };
  process.on('SIGTERM', onEarlySignal);
  process.on('SIGINT', onEarlySignal);
  void app.whenReady().then(() => {
    process.off('SIGTERM', onEarlySignal);
    process.off('SIGINT', onEarlySignal);
    process.on('SIGTERM', onShutdownSignal);
    process.on('SIGINT', onShutdownSignal);
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
