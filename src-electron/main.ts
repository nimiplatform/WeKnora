import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { app, BrowserWindow, ipcMain, Menu, protocol, session, webContents } from 'electron';
import { configureNimiElectronAppHostProfile } from '@nimiplatform/kit/shell/electron/host-profile';
import type { NimiElectronLocalAppTunnelProxy } from '@nimiplatform/kit/shell/electron/main';
import type { TunnelAuthForwarder } from './tunnel-bridge.js';

declare const __NIMI_ELECTRON_PRODUCTION__: boolean;

// Bind user data, session data and temp to the Host profile Nimi Desktop
// prepared under the selected data root, before any session or window and
// before the rest of Kit loads: a module that failed to load first would
// leave Electron on its default paths in the OS user's profile.
try {
  configureNimiElectronAppHostProfile(app);
} catch (error) {
  process.stderr.write(`[nimi-app-host-profile] ${error instanceof Error ? error.message : String(error)}\n`);
  app.exit(78);
  throw error;
}

const {
  createNimiElectronAppChromeHost,
  createNimiElectronAppChromeWindowOptions,
  isAllowedElectronRendererUrl,
  registerNimiElectronAppAssetProtocolScheme,
  registerNimiElectronAppBridge,
} = await import('@nimiplatform/kit/shell/electron/main');

const { WEKNORA_TUNNEL_ROUTES, createTunnelAuthForwarder } = await import('./tunnel-bridge.js');
const { Workspace } = await import('./workspace.js');

const APP_ID = 'io.github.nimiplatform.weknora';
const NATIVE_BUNDLE_IDENTIFIER = 'ai.nimi.apps.io.github.nimiplatform.weknora';
const IS_PRODUCTION_BUNDLE = typeof __NIMI_ELECTRON_PRODUCTION__ !== 'undefined'
  && __NIMI_ELECTRON_PRODUCTION__;
const currentDir = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(currentDir, '..');
const appIconPath = path.join(currentDir, process.platform === 'win32' ? 'app-icon.ico' : process.platform === 'darwin' ? 'app-icon-macos.png' : 'app-icon.png');
if (IS_PRODUCTION_BUNDLE && !existsSync(appIconPath)) throw new Error('Packaged App icon is missing.');
const windowIcon = existsSync(appIconPath) ? appIconPath : undefined;
const preloadPath = path.join(currentDir, 'preload.cjs');
const productionRendererUrl = pathToFileURL(path.join(appRoot, 'dist', 'index.html')).toString();
const developmentRendererUrl = readDevelopmentRendererUrl();
const rendererUrl = developmentRendererUrl || productionRendererUrl;
const allowedRendererUrls = [rendererUrl];

let bridge: ReturnType<typeof registerNimiElectronAppBridge> | undefined;
let workspace: InstanceType<typeof Workspace> | undefined;
let opening: Promise<void> | undefined;
let tunnelForwarder: TunnelAuthForwarder | undefined;
let tunnelProxy: NimiElectronLocalAppTunnelProxy | undefined;
let tunnelStartPromise: Promise<void> | undefined;
let workspaceEpoch = 0;
const pendingShutdowns = new Set<Promise<void>>();
let resettingRenderer = false;
let quitting = false;
let quitReady = false;
let quitCleanupPromise: Promise<void> | undefined;

function trackShutdown(task: Promise<void>): Promise<void> {
  pendingShutdowns.add(task);
  void task.finally(() => {
    pendingShutdowns.delete(task);
  });
  return Promise.allSettled([...pendingShutdowns]).then(() => undefined);
}

function stopTunnel(): Promise<void> {
  const proxy = tunnelProxy;
  const forwarder = tunnelForwarder;
  tunnelProxy = undefined;
  tunnelForwarder = undefined;
  return trackShutdown(
    Promise.allSettled([
      proxy ? proxy.close().catch(() => undefined) : Promise.resolve(),
      forwarder ? forwarder.close().catch(() => undefined) : Promise.resolve(),
    ]).then(() => undefined),
  );
}

function stopWorkspace(): Promise<void> {
  workspaceEpoch += 1;
  const worker = workspace;
  const proxy = tunnelProxy;
  const forwarder = tunnelForwarder;
  workspace = undefined;
  opening = undefined;
  tunnelProxy = undefined;
  tunnelForwarder = undefined;
  tunnelStartPromise = undefined;
  return trackShutdown(
    Promise.allSettled([
      proxy ? proxy.close().catch(() => undefined) : Promise.resolve(),
      forwarder ? forwarder.close().catch(() => undefined) : Promise.resolve(),
      worker ? worker.close().catch(() => undefined) : Promise.resolve(),
    ]).then(() => undefined),
  );
}

async function startWorkspaceTunnel(
  activeBridge: ReturnType<typeof registerNimiElectronAppBridge>,
  worker: InstanceType<typeof Workspace>,
  epoch: number,
): Promise<void> {
  if (epoch !== workspaceEpoch || worker.controller.signal.aborted || quitting || !worker.origin) {
    return;
  }
  await stopTunnel();
  if (epoch !== workspaceEpoch || worker.controller.signal.aborted || quitting || !worker.origin) {
    return;
  }

  const forwarder = await createTunnelAuthForwarder({
    targetOrigin: worker.origin,
    token: worker.proof,
    routes: WEKNORA_TUNNEL_ROUTES,
  });

  if (epoch !== workspaceEpoch || worker.controller.signal.aborted || quitting) {
    await forwarder.close().catch(() => undefined);
    return;
  }

  let proxy: NimiElectronLocalAppTunnelProxy;
  try {
    proxy = await activeBridge.startLocalAppTunnel({
      baseUrl: forwarder.baseUrl,
      routes: WEKNORA_TUNNEL_ROUTES,
      locationPolicy: 'strip',
      onClosed: (reason) => {
        if (tunnelProxy === proxy) {
          tunnelProxy = undefined;
        }
        if (tunnelForwarder === forwarder) {
          tunnelForwarder = undefined;
        }
        void forwarder.close().catch(() => undefined);
        if (!quitting && epoch === workspaceEpoch && reason) {
          process.stderr.write(`[weknora-tunnel] closed: ${reason}\n`);
        }
      },
    });
  } catch (error) {
    await forwarder.close().catch(() => undefined);
    throw error;
  }

  if (epoch !== workspaceEpoch || worker.controller.signal.aborted || quitting) {
    await proxy.close().catch(() => undefined);
    await forwarder.close().catch(() => undefined);
    return;
  }

  tunnelForwarder = forwarder;
  tunnelProxy = proxy;
}

function ensureWorkspaceTunnel(
  activeBridge: ReturnType<typeof registerNimiElectronAppBridge>,
  worker: InstanceType<typeof Workspace>,
  epoch: number,
): Promise<void> {
  if (tunnelProxy || tunnelStartPromise) {
    return tunnelStartPromise ?? Promise.resolve();
  }
  const run = startWorkspaceTunnel(activeBridge, worker, epoch)
    .catch((error: unknown) => {
      if (epoch === workspaceEpoch && !worker.controller.signal.aborted && !quitting) {
        process.stderr.write(`[weknora-tunnel] ${error instanceof Error ? error.message : String(error)}\n`);
      }
    })
    .finally(() => {
      if (tunnelStartPromise === run) {
        tunnelStartPromise = undefined;
      }
    });
  tunnelStartPromise = run;
  return run;
}

app.setName('WeKnora');
if (process.platform === 'win32') {
  app.setAppUserModelId(IS_PRODUCTION_BUNDLE ? NATIVE_BUNDLE_IDENTIFIER : `ai.nimi.dev.apps.${APP_ID}`);
}
const chromeHost = createNimiElectronAppChromeHost({
  metadata: { name: 'WeKnora', version: '0.9.1' },
  allowedRendererUrls,
  app,
  appCommands: [{ id: 'app.nimi-account', menu: 'file', labels: { en: 'Nimi account', zh: 'Nimi 账号' } }],
  menu: {
    buildFromTemplate: (template) => Menu.buildFromTemplate(template as Electron.MenuItemConstructorOptions[]),
    setApplicationMenu: (menu) => Menu.setApplicationMenu(menu as Electron.Menu | null),
  },
});
registerNimiElectronAppAssetProtocolScheme(protocol);

void app.whenReady().then(async () => {
  if (process.platform === 'darwin' && !IS_PRODUCTION_BUNDLE && windowIcon) app.dock?.setIcon(windowIcon);
  const activeBridge = registerNimiElectronAppBridge({
    chromeHost,
    appId: APP_ID,
    allowedRendererUrls,
    assetMediaPlatform: { protocol, webRequest: session.defaultSession.webRequest, webContents },
    ipcMain,
    appCommandHandlers: {
      'weknora.workspace': async ({ payload }) => {
        if (Object.keys(payload).length) throw new Error('Workspace takes no parameters');
        if (!workspace || workspace.controller.signal.aborted) {
          const epoch = ++workspaceEpoch;
          const worker = new Workspace(activeBridge.services);
          workspace = worker;
          opening = worker
            .open(
              app.getPath('userData'),
              IS_PRODUCTION_BUNDLE
                ? path.join(process.resourcesPath, 'weknora-service')
                : path.join(appRoot, '.nimi', 'local', 'weknora-service'),
              IS_PRODUCTION_BUNDLE ? undefined : appRoot,
            )
            .then(async () => {
              if (epoch !== workspaceEpoch || worker.controller.signal.aborted || quitting) {
                throw new Error('WeKnora workspace session superseded');
              }
              await ensureWorkspaceTunnel(activeBridge, worker, epoch);
            })
            .catch(async (error) => {
              if (workspace === worker) {
                await stopWorkspace();
              } else {
                await worker.close().catch(() => undefined);
              }
              throw error;
            });
        }
        const worker = workspace;
        await opening;
        worker.controller.signal.throwIfAborted();
        return { origin: worker.origin };
      },
    },
    onSessionReady: () => {
      if (!quitting && workspace && workspace.origin && !workspace.controller.signal.aborted) {
        void ensureWorkspaceTunnel(activeBridge, workspace, workspaceEpoch);
      }
    },
    onSessionInvalidated: () => {
      void stopWorkspace();
      resetAccountScopedRenderer();
    },
  });
  bridge = activeBridge;

  session.defaultSession.webRequest.onBeforeSendHeaders((details, callback) => {
    const worker = workspace;
    const headers = { ...details.requestHeaders };
    if (
      worker?.origin
      && new URL(details.url).origin === worker.origin
      && details.frame
      && !details.frame.parent
      && isAllowedElectronRendererUrl(details.frame.url, allowedRendererUrls)
      && BrowserWindow.getAllWindows().some((w) => w.webContents.id === details.webContentsId)
    ) {
      headers['X-WeKnora-Process'] = worker.proof;
      if (new URL(details.url).pathname === '/api/v1/auth/auto-setup') {
        headers['X-WeKnora-Desktop-Token'] = worker.proof;
      }
    }
    callback({ requestHeaders: headers });
  });

  await createMainWindow();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) void createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' && !resettingRenderer && BrowserWindow.getAllWindows().length === 0) app.quit();
});

app.on('before-quit', (event) => {
  if (quitReady) return;
  event.preventDefault();
  quitting = true;
  if (quitCleanupPromise) return;
  quitCleanupPromise = (async () => {
    try {
      bridge?.unregister();
    } catch {
      // ignore bridge unregister errors during shutdown
    }
    await stopWorkspace();
  })().finally(() => {
    quitReady = true;
    app.quit();
  });
});

// A revoked/account-changed scope must not leave renderer timers or queued
// promises alive to use the rebound Host. This does not run on normal renewal.
function resetAccountScopedRenderer(): void {
  const windows = BrowserWindow.getAllWindows();
  if (quitting || windows.length === 0) return;
  resettingRenderer = true;
  try {
    for (const window of windows) window.destroy();
    void createMainWindow().catch((error: unknown) => {
      process.stderr.write(`[nimi-app-session-reset] ${error instanceof Error ? error.message : String(error)}\n`);
    });
  } finally {
    resettingRenderer = false;
  }
}

async function createMainWindow(): Promise<void> {
  const window = new BrowserWindow({
    ...createNimiElectronAppChromeWindowOptions(),
    width: 1180,
    height: 780,
    minWidth: 360,
    minHeight: 560,
    title: 'WeKnora',
    icon: windowIcon,
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  chromeHost.bindWindow(window);
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedElectronRendererUrl(url, allowedRendererUrls)) event.preventDefault();
  });
  try {
    await window.loadURL(rendererUrl);
  } catch (error) {
    if (!window.isDestroyed()) throw error;
  }
}

function readDevelopmentRendererUrl(): string {
  const flag = '--nimi-dev-renderer-url';
  const prefix = '--nimi-dev-renderer-url=';
  const hasDevelopmentRendererArgument = process.argv.some((value) => value === flag || value.startsWith(prefix));
  if (IS_PRODUCTION_BUNDLE && hasDevelopmentRendererArgument) {
    throw new Error('The production Electron bundle rejects --nimi-dev-renderer-url.');
  }
  if (process.argv.includes(flag)) throw new Error('Nimi development renderer URL is missing.');
  const values = process.argv.filter((value) => value.startsWith(prefix));
  if (values.length === 0) return '';
  if (values.length !== 1) throw new Error('Nimi development renderer URL must be singular.');
  const selected = values[0];
  if (!selected) throw new Error('Nimi development renderer URL is missing.');
  const raw = selected.slice(prefix.length);
  const parsed = new URL(raw);
  if (
    parsed.protocol !== 'http:'
    || !['127.0.0.1', 'localhost', '[::1]', '::1'].includes(parsed.hostname.toLowerCase())
    || !parsed.port
    || parsed.username
    || parsed.password
    || (parsed.pathname !== '/' && parsed.pathname !== '')
    || parsed.search
    || parsed.hash
  ) {
    throw new Error('Nimi development renderer URL must be exact loopback.');
  }
  return parsed.origin;
}
