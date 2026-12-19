// Decides what to render, and when. Both desktop windows stay loaded and keep
// polling while hidden, so work for a window nobody can see waits until it shows.
import { renderChart } from './chart.js';
import { renderCompactView, reportTrayStatus } from './compact.js';
import { formatCountdown } from './format.js';
import { renderActivity, renderBreakdown, renderMetrics, renderSources } from './history.js';
import { renderInsights } from './insights.js';
import { renderLimits } from './limits.js';
import { renderAttention, renderNotifications } from './notifications.js';
import { state } from './state.js';

// The tray window disables background throttling, which pins `document.hidden`
// to false. There, the main process reports the real visibility instead.
let reportedVisible = null;
let pending = false;

const isVisible = () => reportedVisible ?? !document.hidden;

function renderAllowances() {
  renderNotifications();
  if (state.compactMode) return renderCompactView();
  renderLimits();
  renderAttention();
}

function renderHistory() {
  if (state.compactMode) return;
  renderChart();
  renderMetrics();
  renderInsights();
  renderBreakdown();
  renderSources();
  renderActivity();
}

export function renderVisible() {
  pending = false;
  document.body.classList.toggle('compact-mode', state.compactMode);
  renderAllowances();
  renderHistory();
  renderStatus();
}

/** Renders new data now, or once the window becomes visible. */
export function update({ allowancesOnly = false } = {}) {
  // The boot screen covers the empty dashboard until the first answer.
  document.body.classList.add('is-ready');
  reportTrayStatus();
  if (!isVisible()) pending = true;
  else if (allowancesOnly) renderAllowances();
  else renderVisible();
}

export function renderPending() {
  if (pending && isVisible()) renderVisible();
}

export function setVisible(visible) {
  reportedVisible = visible;
  renderPending();
}

const setText = (selector, text) => { document.querySelector(selector).textContent = text; };

/** Connection state, sync age, and the poll countdown. */
export function renderStatus() {
  if (!isVisible()) return;
  const { snapshot, syncError, paused, settings } = state;
  const seconds = Math.max(0, Math.floor((Date.now() - Math.max(snapshot.fetchedAt, snapshot.allowanceFetchedAt ?? 0)) / 1000));
  const age = seconds < 5 ? 'Updated just now' : seconds < 60 ? `Updated ${seconds}s ago` : `Updated ${Math.floor(seconds / 60)}m ago`;
  const synced = snapshot.fetchedAt || snapshot.allowanceFetchedAt;

  setText('#connection-title', syncError ? 'Sync unavailable · showing last snapshot' : snapshot.fetchedAt ? 'Connected to your local tools' : 'Reading local usage');
  document.querySelector('#connection-title').classList.toggle('has-error', syncError);
  setText('#topbar-sync-label', syncError ? 'Sync unavailable' : synced ? age : 'Reading local sources…');
  setText('#compact-sync-label', paused ? 'Live sync paused' : synced ? age : 'Reading local sources…');
  setText('#compact-next-poll', formatCountdown(state.secondsToPoll));
  setText('#next-poll', formatCountdown(state.secondsToPoll));
  setText('#live-toggle-label', paused ? 'Polling paused' : 'Live mode');
  setText('#sidebar-status', syncError ? 'Sync unavailable' : paused ? 'Local sync paused' : 'Local sync online');
  setText('#sidebar-status-detail', paused ? 'Resume to refresh sources' : `Polling every ${settings.pollSeconds} sec`);
}

let toastTimer;
export function showToast(message) {
  const toast = document.querySelector('#toast');
  setText('#toast-copy', message);
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 2600);
}
