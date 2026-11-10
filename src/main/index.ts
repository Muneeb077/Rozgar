import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { BrowserWindow, app, ipcMain, session, shell, type Session, type WebContents } from 'electron';
import { createIpcRouter, type IpcSenderEvent } from './ipc/router';
import { buildCsp, isSafeExternalUrl, isTrustedRendererUrl, type RendererLocation } from './security';

const APP_TITLE = 'Rozgar';
const mainDir = import.meta.dirname;
const devServerUrl = !app.isPackaged ? process.env['ELECTRON_RENDERER_URL'] : undefined;

const rendererLocation: RendererLocation = devServerUrl
  ? { kind: 'dev', origin: new URL(devServerUrl).origin }
  : { kind: 'file', fileUrl: pathToFileURL(join(mainDir, '../renderer/index.html')).href };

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

function openExternalIfSafe(url: string): void {
  if (isSafeExternalUrl(url)) {
    void shell.openExternal(url);
  }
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
  // No in-app navigation at all; https links go to the system browser.
  contents.on('will-navigate', (event, url) => {
    event.preventDefault();
    openExternalIfSafe(url);
  });
  contents.on('will-redirect', (event) => event.preventDefault());
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    openExternalIfSafe(url);
    return { action: 'deny' };
  });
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
    },
  });

  const id = win.webContents.id;
  appWebContents.add(id);
  win.on('closed', () => appWebContents.delete(id));
  // Keep the window title fixed regardless of document.title changes.
  win.on('page-title-updated', (event) => event.preventDefault());
  win.once('ready-to-show', () => win.show());

  if (rendererLocation.kind === 'dev' && devServerUrl) {
    void win.loadURL(devServerUrl);
  } else {
    void win.loadFile(join(mainDir, '../renderer/index.html'));
  }
  return win;
}

const router = createIpcRouter({
  isTrustedSender,
  handlers: {
    'app.ping': () => 'pong' as const,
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
