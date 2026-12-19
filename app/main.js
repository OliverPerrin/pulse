import { renderChart, setupChartTooltip } from './chart.js';
import { renderBreakdown } from './history.js';
import { hydrateIcons } from './icons.js';
import { renderInsights } from './insights.js';
import { markRead, notificationItems } from './notifications.js';
import { handleKeydown, openTarget, setCompactMode, setPanel, setupNavigation, showDefinitions, togglePanel } from './panels.js';
import { setupProviders } from './providers.js';
import { renderPending, renderVisible, setVisible, showToast, update } from './render.js';
import { defaultSettings, isDesktop, isTray, state, writeStored } from './state.js';
import { selectRange, startPolling, syncUsage } from './sync.js';

const on = (selector, type, handler) => document.querySelector(selector).addEventListener(type, handler);

/** Wires a group of `data-<name>` buttons, of which one is always active. */
function onChoice(name, handler) {
  const buttons = document.querySelectorAll(`[data-${name}]`);
  for (const button of buttons) button.addEventListener('click', () => {
    for (const item of buttons) item.classList.toggle('active', item === button);
    handler(button.getAttribute(`data-${name}`));
  });
}

function setupHistoryControls() {
  onChoice('range', value => {
    selectRange(value === 'lifetime' ? value : Number(value));
    void syncUsage({ quiet: true });
  });
  onChoice('metric', metric => {
    state.metric = metric;
    renderChart();
    renderInsights();
  });
  onChoice('filter', filter => {
    state.filter = filter;
    renderBreakdown();
  });
  onChoice('table-mode', mode => {
    state.tableMode = mode;
    document.querySelector('#table-search').placeholder = mode === 'day' ? 'Filter dates' : 'Filter models';
    renderBreakdown();
  });
  on('#table-search', 'input', event => {
    state.query = event.target.value;
    renderBreakdown();
  });
  on('#toggle-rows', 'click', () => {
    state.expandedTable = !state.expandedTable;
    renderBreakdown();
  });
}

function setupSyncControls() {
  for (const selector of ['#sync-button', '#topbar-refresh', '#compact-sync']) on(selector, 'click', () => void syncUsage());
  on('#live-toggle', 'click', () => {
    state.paused = !state.paused;
    update();
    showToast(state.paused ? 'Live polling paused' : 'Live polling resumed');
  });
}

const settingInputs = { pollSeconds: '#poll-interval', notifyCritical: '#notify-critical', notifySync: '#notify-sync', compactDefault: '#compact-default' };

function showSettings() {
  for (const [name, selector] of Object.entries(settingInputs)) {
    const input = document.querySelector(selector);
    if (input.type === 'checkbox') input.checked = state.settings[name];
    else input.value = state.settings[name];
  }
}

function saveSettings(settings) {
  state.settings = settings;
  state.secondsToPoll = settings.pollSeconds;
  writeStored('settings', settings);
  showSettings();
  update();
}

function setupSettings() {
  for (const [name, selector] of Object.entries(settingInputs)) on(selector, 'change', ({ target }) => {
    saveSettings({ ...state.settings, [name]: target.type === 'checkbox' ? target.checked : Number(target.value) });
  });
  on('#reset-settings', 'click', () => {
    saveSettings({ ...defaultSettings });
    showToast('Default settings restored');
  });
  showSettings();
}

function setupNavigationControls() {
  on('#notifications-button', 'click', () => togglePanel('notifications-panel'));
  on('#open-alerts', 'click', () => togglePanel('notifications-panel'));
  on('#settings-button', 'click', () => togglePanel('settings-panel'));
  on('#panel-scrim', 'click', () => setPanel(null));
  for (const button of document.querySelectorAll('[data-close-panel]')) button.addEventListener('click', () => setPanel(null));
  on('#limit-help', 'click', () => showDefinitions('#limit-definitions'));
  on('#value-help', 'click', () => showDefinitions('#value-definitions'));
  on('#view-insights', 'click', () => openTarget('#usage-insights'));

  for (const selector of ['#compact-view-button', '#sidebar-compact-button', '#enter-compact']) on(selector, 'click', () => setCompactMode(true));
  on('#exit-compact', 'click', () => isTray ? openTarget('#overview') : setCompactMode(false));
  on('#compact-open-alerts', 'click', () => {
    if (isTray) return openTarget('#attention');
    setCompactMode(false);
    setPanel('notifications-panel');
  });

  on('#mark-all-read', 'click', () => {
    markRead(notificationItems().map(({ id }) => id));
    showToast('All notifications marked as read');
  });
  // Alerts, balances, and notifications all name the section they open.
  document.addEventListener('click', event => {
    if (event.target.closest('[data-open-notifications]')) return togglePanel('notifications-panel');
    const link = event.target.closest('[data-target]');
    if (!link) return;
    if (link.dataset.notification) markRead([link.dataset.notification]);
    openTarget(link.dataset.target);
  });
  document.addEventListener('keydown', handleKeydown);
}

function setupDesktop() {
  const desktop = window.pulseDesktop;
  document.addEventListener('visibilitychange', renderPending);
  desktop?.onNavigate(openTarget);
  desktop?.onSyncRequested(() => void syncUsage());
  desktop?.onFullscreenChanged(fullscreen => document.body.classList.toggle('desktop-fullscreen', fullscreen));
  desktop?.onSurfaceVisibility(setVisible);
}

document.body.classList.toggle('desktop-tray-surface', isTray);
document.body.classList.toggle('desktop-app-surface', isDesktop);
hydrateIcons();
setupHistoryControls();
setupSyncControls();
setupSettings();
setupNavigationControls();
setupNavigation();
setupChartTooltip();
setupDesktop();
renderVisible();

void setupProviders();
void syncUsage({ quiet: true });
startPolling();
