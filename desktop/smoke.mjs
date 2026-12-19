// The packaged-app check. The updater runs it before and after it replaces an
// installation, and reads the PULSE_SMOKE line.
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { trayTitle } from './tray-status.mjs';

const SYNC_TIMEOUT_MS = 60_000;
const WINDOW_SIZES = [[720, 520], [900, 640], [1440, 900]];
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const evaluate = (window, script) => window.webContents.executeJavaScript(script);

/** Resolves once a window shows a complete first sync. */
export const waitForSnapshot = window => evaluate(window, `(async () => {
  const deadline = Date.now() + ${SYNC_TIMEOUT_MS};
  const ready = () => document.querySelector('#connection-title').textContent === 'Connected to your local tools';
  while (!ready() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
  return ready();
})()`);

const imagesLoaded = window => evaluate(window, `Promise.all([...document.images].map(image => image.decode().then(() => image.naturalWidth > 0, () => false)))
  .then(results => results.length > 0 && results.every(Boolean))`);

/** In a window, the logo must clear the traffic lights. In full screen there are none. */
async function checkLogoOffset(window) {
  const measure = async fullscreen => {
    window.webContents.send('pulse:fullscreen-changed', fullscreen);
    await pause(50);
    return evaluate(window, `document.querySelector('.brand').getBoundingClientRect().top`);
  };
  const fullscreenTop = await measure(true);
  return fullscreenTop >= 0 && fullscreenTop < 58 && await measure(false) >= 58;
}

async function checkResize(window, capture) {
  const bounds = window.getBounds();
  let passed = true;
  for (const [width, height] of WINDOW_SIZES) {
    window.setSize(width, height, false);
    await pause(150);
    passed &&= await evaluate(window, `document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1
      && [...document.querySelectorAll('.nav-item')].some(item => {
        const { width, height, left, right } = item.getBoundingClientRect();
        return width > 0 && height > 0 && left >= 0 && right <= innerWidth + 1;
      })`);
    await capture(`pulse-review-${width}.png`);
  }
  window.setBounds(bounds, false);
  return passed;
}

export async function runSmokeTest({ baseUrl, mainWindow, trayWindow, tray, isMac, iconLoaded, dockVisible, getTrayStatus, saveWindowState, readWindowState, screenshotsDir }) {
  const capture = async name => {
    if (!screenshotsDir) return;
    mkdirSync(screenshotsDir, { recursive: true });
    writeFileSync(path.join(screenshotsDir, name), (await mainWindow.webContents.capturePage()).toPNG());
  };
  const response = await fetch(`${baseUrl}/api/usage?days=30`);
  const snapshot = response.ok ? await response.json() : {};

  // Hidden windows defer their work, so render both as if the user opened them.
  for (const window of [mainWindow, trayWindow]) window.webContents.send('pulse:surface-visibility', true);
  const snapshotsReady = await Promise.all([mainWindow, trayWindow].map(waitForSnapshot));
  if (await evaluate(mainWindow, `document.querySelector('#provider-dialog').open`)) await capture('pulse-setup.png');
  await evaluate(mainWindow, `document.querySelector('#provider-dialog').close()`);

  const dashboardImagesLoaded = (await Promise.all([mainWindow, trayWindow].map(imagesLoaded))).every(Boolean);
  const isolated = `Boolean(window.pulseDesktop) && typeof window.require === 'undefined' && typeof window.process === 'undefined'`;
  const compact = await evaluate(trayWindow, `({
    active: document.body.classList.contains('compact-mode'),
    accounts: document.querySelectorAll('.compact-account').length,
    windows: document.querySelectorAll('.compact-window').length,
    fits: document.documentElement.scrollHeight <= document.documentElement.clientHeight
  })`);
  const { accounts } = getTrayStatus();
  const windowCount = accounts.reduce((total, account) => total + account.windows.length, 0);
  const fullscreenLogoResponsive = await checkLogoOffset(mainWindow);
  const windowResizeResponsive = await checkResize(mainWindow, capture);
  saveWindowState();

  const result = {
    baseUrl,
    apiSnapshotValid: Number.isFinite(snapshot.fetchedAt) && Array.isArray(snapshot.providers) && Array.isArray(snapshot.codexAccounts),
    dashboardImagesLoaded,
    iconLoaded,
    dockIconVisible: dockVisible,
    mainLoaded: await evaluate(mainWindow, `document.body.classList.contains('desktop-app-surface')`),
    trayLoaded: await evaluate(trayWindow, `document.body.classList.contains('desktop-tray-surface')`),
    rendererSandboxed: await evaluate(mainWindow, isolated) && await evaluate(trayWindow, isolated),
    liveSnapshotReady: snapshotsReady.every(Boolean),
    fullscreenLogoResponsive,
    windowResizeResponsive,
    windowStatePersisted: JSON.stringify(readWindowState()?.bounds) === JSON.stringify(mainWindow.getNormalBounds()),
    trayCompactReady: compact.active && compact.fits && compact.accounts === accounts.length && compact.windows === windowCount,
    menuBarAllAccountsReady: !isMac || (accounts.length > 0 && tray.getTitle() === trayTitle(getTrayStatus()))
  };
  console.log(`PULSE_SMOKE ${JSON.stringify(result)}`);
  const failed = Object.keys(result).filter(key => key !== 'baseUrl' && result[key] !== true);
  if (failed.length) throw new Error(`Smoke checks failed: ${failed.join(', ')}`);
}
