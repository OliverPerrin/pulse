import electronMain from 'electron/main';
import electronCommon from 'electron/common';
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runSmokeTest, waitForSnapshot } from './smoke.mjs';
import { emptyTrayStatus, sanitizeTrayStatus, trayMenuLabels, trayTitle, trayTooltip } from './tray-status.mjs';
import { minimumWindowSize, restoreWindowState, trayWindowBounds } from './window-state.mjs';

const { app, BrowserWindow, ipcMain, Menu, screen, shell, Tray } = electronMain;
const { nativeImage } = electronCommon;

const desktopDir = path.dirname(fileURLToPath(import.meta.url));
const iconPath = path.join(desktopDir, '..', 'app', 'icon.png');
const isMac = process.platform === 'darwin';
const isDevelopment = !app.isPackaged;
const option = name => {
  const index = process.argv.indexOf(name);
  return index < 0 ? null : process.argv[index + 1];
};
const smokeTest = process.argv.includes('--smoke-test');
const updaterReadyFile = option('--updater-ready-file');
const preferredPort = Number(process.env.PULSE_DESKTOP_PORT) || (isDevelopment ? 5188 : 5187);
const allowedTargets = new Set(['#overview', '#attention', '#limits', '#usage', '#usage-insights', '#sources', '#breakdown', '#activity-log']);

let baseUrl = '';
let mainWindow = null;
let pulseServer = null;
let tray = null;
let trayWindow = null;
let isQuitting = false;
let trayStatus = emptyTrayStatus;
let applicationIcon = null;
let windowStateTimer = null;

app.setName('Pulse');
if (isDevelopment || smokeTest) {
  const developmentUserData = smokeTest
    ? path.join(os.tmpdir(), `pulse-smoke-${process.pid}`)
    : path.join(app.getPath('appData'), 'Pulse Development');
  mkdirSync(developmentUserData, { recursive: true });
  app.setPath('userData', developmentUserData);
}
app.enableSandbox();

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

function expandCliPath() {
  const userHome = os.homedir();
  const additions = [
    path.join(userHome, '.local', 'bin'),
    path.join(userHome, '.npm-global', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin'
  ];
  const existing = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  process.env.PATH = [...new Set([...additions, ...existing])].join(path.delimiter);
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (error) => {
      server.off('listening', onListening);
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      const address = server.address();
      resolve(typeof address === 'object' && address ? address.port : port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, '127.0.0.1');
  });
}

async function startLocalServer() {
  expandCliPath();
  ({ server: pulseServer } = await import('../server/index.mjs'));
  let selectedPort;
  try {
    selectedPort = await listen(pulseServer, preferredPort);
  } catch (error) {
    if (error?.code !== 'EADDRINUSE') throw error;
    selectedPort = await listen(pulseServer, 0);
  }
  baseUrl = `http://127.0.0.1:${selectedPort}`;
  return baseUrl;
}

function rendererPreferences({ backgroundThrottling = true } = {}) {
  return {
    preload: path.join(desktopDir, 'preload.cjs'),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webviewTag: false,
    backgroundThrottling,
    partition: 'persist:pulse'
  };
}

function secureWindow(window) {
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url) && !url.startsWith(baseUrl)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  window.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(baseUrl)) event.preventDefault();
  });
}

function readWindowState() {
  try {
    return JSON.parse(readFileSync(path.join(app.getPath('userData'), 'window-state.json'), 'utf8'));
  } catch {
    return null;
  }
}

function saveWindowState() {
  clearTimeout(windowStateTimer);
  windowStateTimer = null;
  if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isFullScreen() || mainWindow.isMinimized()) return;
  const destination = path.join(app.getPath('userData'), 'window-state.json');
  const temporary = `${destination}.${process.pid}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify({ bounds: mainWindow.getNormalBounds(), maximized: mainWindow.isMaximized() }), { mode: 0o600 });
    renameSync(temporary, destination);
  } catch (error) {
    console.warn('Pulse could not save window position:', error.message);
  }
}

function scheduleWindowStateSave() {
  clearTimeout(windowStateTimer);
  windowStateTimer = setTimeout(saveWindowState, 250);
}

function fitWindowsToDisplays() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    const display = screen.getDisplayMatching(mainWindow.getNormalBounds());
    const minimum = minimumWindowSize(display.workArea);
    mainWindow.setMinimumSize(minimum.minWidth, minimum.minHeight);
    if (!mainWindow.isFullScreen() && !mainWindow.isMaximized()) {
      const restored = restoreWindowState({ bounds: mainWindow.getBounds() }, screen.getAllDisplays(), screen.getPrimaryDisplay());
      mainWindow.setBounds(restored.bounds, false);
    }
  }
  if (trayWindow?.isVisible() && tray) positionTrayWindow(tray.getBounds());
}

async function createMainWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) return mainWindow;
  const restored = restoreWindowState(readWindowState(), screen.getAllDisplays(), screen.getPrimaryDisplay());
  mainWindow = new BrowserWindow({
    title: 'Pulse',
    ...restored.bounds,
    minWidth: restored.minWidth,
    minHeight: restored.minHeight,
    show: false,
    backgroundColor: '#15171c',
    titleBarStyle: isMac ? 'hiddenInset' : 'default',
    trafficLightPosition: isMac ? { x: 17, y: 19 } : undefined,
    icon: iconPath,
    webPreferences: rendererPreferences()
  });
  secureWindow(mainWindow);
  mainWindow.on('close', (event) => {
    saveWindowState();
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
  for (const event of ['resize', 'move', 'maximize', 'unmaximize']) mainWindow.on(event, scheduleWindowStateSave);
  mainWindow.on('closed', () => { mainWindow = null; });
  mainWindow.on('show', () => sendSurfaceVisibility(mainWindow, true));
  mainWindow.on('hide', () => sendSurfaceVisibility(mainWindow, false));
  mainWindow.on('enter-full-screen', () => mainWindow?.webContents.send('pulse:fullscreen-changed', true));
  mainWindow.on('leave-full-screen', () => mainWindow?.webContents.send('pulse:fullscreen-changed', false));
  await mainWindow.loadURL(`${baseUrl}/?surface=desktop`);
  if (restored.maximized) mainWindow.maximize();
  mainWindow.webContents.send('pulse:fullscreen-changed', mainWindow.isFullScreen());
  if (!smokeTest) {
    mainWindow.show();
    mainWindow.focus();
    if (isMac) app.focus({ steal: true });
  }
  return mainWindow;
}

// `backgroundThrottling: false` pins document.visibilityState to 'visible', so
// the renderer cannot tell on its own that the popover is off screen. The main
// process is the only place that knows, and it says so explicitly.
function sendSurfaceVisibility(window, visible) {
  if (window && !window.isDestroyed()) window.webContents.send('pulse:surface-visibility', visible);
}

function normalizedTarget(target) {
  return typeof target === 'string' && allowedTargets.has(target) ? target : '#overview';
}

async function showMainWindow(target = '#overview') {
  const window = await createMainWindow();
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
  if (isMac) app.focus({ steal: true });
  window.webContents.send('pulse:navigate', normalizedTarget(target));
  if (trayWindow?.isVisible()) trayWindow.hide();
}

async function createTrayWindow() {
  trayWindow = new BrowserWindow({
    title: 'Pulse menu bar',
    width: 420,
    height: 640,
    show: false,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: true,
    alwaysOnTop: true,
    backgroundColor: '#00000000',
    webPreferences: rendererPreferences({ backgroundThrottling: false })
  });
  secureWindow(trayWindow);
  trayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  trayWindow.on('blur', () => {
    if (!trayWindow.webContents.isDevToolsOpened()) trayWindow.hide();
  });
  trayWindow.on('closed', () => { trayWindow = null; });
  trayWindow.on('show', () => sendSurfaceVisibility(trayWindow, true));
  trayWindow.on('hide', () => sendSurfaceVisibility(trayWindow, false));
  await trayWindow.loadURL(`${baseUrl}/?surface=tray`);
  sendSurfaceVisibility(trayWindow, trayWindow.isVisible());
  return trayWindow;
}

function positionTrayWindow(bounds) {
  if (!trayWindow) return;
  const display = screen.getDisplayNearestPoint({ x: Math.round(bounds.x), y: Math.round(bounds.y) });
  trayWindow.setBounds(trayWindowBounds(bounds, display.workArea), false);
}

function toggleTrayWindow(bounds = tray?.getBounds()) {
  if (!trayWindow || !bounds) return;
  if (trayWindow.isVisible()) {
    trayWindow.hide();
    return;
  }
  positionTrayWindow(bounds);
  trayWindow.show();
  trayWindow.focus();
}

let shownTitle = null;
let shownTooltip = null;

// A status report arrives on every poll, but the text rarely changes. Skipping
// the rest keeps the menu-bar item from redrawing for nothing.
function updateTray() {
  const tooltip = trayTooltip(trayStatus);
  const title = trayTitle(trayStatus);
  if (tooltip !== shownTooltip) tray?.setToolTip(tooltip);
  if (isMac && title !== shownTitle) tray?.setTitle(title, { fontType: 'monospacedDigit' });
  if (tray) [shownTitle, shownTooltip] = [title, tooltip];
}

function trayMenu() {
  return Menu.buildFromTemplate([
    ...trayMenuLabels(trayStatus).map(label => ({ label, enabled: false })),
    { type: 'separator' },
    { label: 'Open Pulse', click: () => void showMainWindow('#overview') },
    { label: 'Sync now', click: () => {
      mainWindow?.webContents.send('pulse:sync');
      trayWindow?.webContents.send('pulse:sync');
    } },
    ...(isMac ? [{
      label: 'Launch at login',
      type: 'checkbox',
      checked: app.getLoginItemSettings().openAtLogin,
      click: (item) => app.setLoginItemSettings({ openAtLogin: item.checked })
    }] : []),
    { type: 'separator' },
    { label: 'Quit Pulse', role: 'quit' }
  ]);
}

function createTray() {
  const source = applicationIcon || nativeImage.createFromPath(iconPath);
  const image = source.resize({ width: isMac ? 19 : 20, height: isMac ? 19 : 20, quality: 'best' });
  tray = new Tray(image);
  tray.setToolTip('Pulse · loading local usage');
  tray.on('click', (_event, bounds) => toggleTrayWindow(bounds));
  tray.on('right-click', () => tray.popUpContextMenu(trayMenu()));
  updateTray();
}

function registerIpc() {
  const fromPulse = (event) => String(event.senderFrame?.url || '').startsWith(baseUrl);
  ipcMain.on('pulse:open-main', (event, target) => {
    if (fromPulse(event)) void showMainWindow(normalizedTarget(target));
  });
  ipcMain.on('pulse:tray-status', (event, payload) => {
    if (!fromPulse(event)) return;
    trayStatus = sanitizeTrayStatus(payload);
    updateTray();
  });
}

function createApplicationMenu() {
  const template = [
    ...(isMac ? [{
      label: 'Pulse',
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { label: 'Open Pulse', accelerator: 'CmdOrCtrl+O', click: () => void showMainWindow('#overview') },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' }
      ]
    }] : []),
    { label: 'View', submenu: [{ role: 'reload' }, { role: 'togglefullscreen' }, ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' }])] },
    { role: 'windowMenu' }
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

async function bootstrap() {
  applicationIcon = nativeImage.createFromPath(iconPath);
  if (applicationIcon.isEmpty()) throw new Error(`Pulse icon could not be loaded from ${iconPath}`);
  if (isMac) {
    app.setActivationPolicy('regular');
    await app.dock?.show();
    // Installed apps use the native bundle icon, including macOS appearance
    // variants. A runtime PNG override bypasses that rendering.
    if (isDevelopment) app.dock?.setIcon(applicationIcon);
  }
  app.setAboutPanelOptions({
    applicationName: 'Pulse',
    applicationVersion: app.getVersion(),
    copyright: 'Copyright © 2026 Oliver Perrin',
    website: 'https://github.com/OliverPerrin/pulse'
  });
  await startLocalServer();
  registerIpc();
  createApplicationMenu();
  await Promise.all([createMainWindow(), createTrayWindow()]);
  createTray();
  for (const event of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(event, fitWindowsToDisplays);

  if (smokeTest) {
    await runSmokeTest({
      baseUrl, mainWindow, trayWindow, tray, isMac, saveWindowState, readWindowState,
      iconLoaded: !applicationIcon.isEmpty(),
      dockVisible: !isMac || app.dock.isVisible(),
      getTrayStatus: () => trayStatus,
      screenshotsDir: option('--smoke-screenshots-dir')
    });
    clearTimeout(smokeTimeout);
    app.quit();
  } else if (updaterReadyFile) {
    await acknowledgeUpdate();
  }
}

// The updater waits for this file. It proves that the dashboard shows live
// data in the real user profile, not just that a process started.
async function acknowledgeUpdate() {
  if (!await waitForSnapshot(mainWindow)) throw new Error('Dashboard did not load a live snapshot');
  const { pulseBuildCommit: commit } = JSON.parse(readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8'));
  const temporary = `${updaterReadyFile}.${process.pid}.tmp`;
  writeFileSync(temporary, JSON.stringify({ pid: process.pid, version: app.getVersion(), commit, baseUrl }), { mode: 0o600 });
  renameSync(temporary, updaterReadyFile);
}

app.on('second-instance', () => { void showMainWindow('#overview'); });
app.on('activate', () => { void showMainWindow('#overview'); });
app.on('before-quit', () => { saveWindowState(); isQuitting = true; });
app.on('will-quit', () => {
  if (pulseServer?.listening) pulseServer.close();
});
app.on('window-all-closed', () => {
  // Pulse remains available in the menu bar until the user explicitly quits.
});

const smokeTimeout = smokeTest ? setTimeout(() => {
  console.error('Pulse smoke test timed out');
  app.exit(1);
}, 90000) : null;

app.whenReady().then(bootstrap).catch((error) => {
  console.error('Pulse failed to start', error);
  isQuitting = true;
  clearTimeout(smokeTimeout);
  app.exit(1);
});
