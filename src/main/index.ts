import { join } from 'node:path';
import {
  BrowserWindow,
  Menu,
  app,
  dialog,
  ipcMain,
  protocol,
  session,
  shell,
  type MenuItemConstructorOptions,
  type Session,
  type WebContents,
} from 'electron';
import { createExternalLinkOpener } from './external-links';
import { createIpcRouter, type IpcSenderEvent } from './ipc/router';
import { createAppProtocolHandler } from './protocol';
import {
  APP_INDEX_URL,
  APP_SCHEME,
  buildCsp,
  isTrustedRendererUrl,
  parseDevServerUrl,
  type RendererLocation,
} from './security';

const APP_TITLE = 'Rozgar';
const mainDir = import.meta.dirname;
const rendererDir = join(mainDir, '../renderer');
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

  void win.loadURL(rendererLocation.kind === 'dev' && devServerUrl ? devServerUrl : APP_INDEX_URL);
  return win;
}

const router = createIpcRouter({
  isTrustedSender,
  handlers: {
    'app.ping': () => 'pong' as const,
    'app.openExternal': ({ url }, { event }) => openExternalLink(url, event.sender),
  },
  onInternalError(channel, error) {
    // Never log payloads; only the channel and error type.
    const kind = error instanceof Error ? error.name : typeof error;
    console.error(`[ipc] ${channel} failed: ${kind}`);
  },
});

// Enforce the sandbox for every renderer, including any created later.
app.enableSandbox();

if (!app.requestSingleInstanceLock()) {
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

  void app.whenReady().then(() => {
    hardenSession(session.defaultSession);
    // Production renderer: only files inside out/renderer, with the CSP header (B0-B03/B0-B04).
    session.defaultSession.protocol.handle(APP_SCHEME, createAppProtocolHandler({ rootDir: rendererDir, csp }));
    if (app.isPackaged) installProductionMenu();
    router.register(ipcMain);
    createMainWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
