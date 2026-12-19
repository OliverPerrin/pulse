// Two independent channels: history for the selected range, which can be slow,
// and account allowances, which are quick and refresh more often.
import { renderStatus, showToast, update } from './render.js';
import { state } from './state.js';

const USAGE_TTL_MS = 24 * 60 * 60_000;
let latestAllowances = null;
let allowanceRequest = null;
let allowanceRetryAt = Infinity;

async function getJson(url) {
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
  return response.json();
}

function setSyncing(syncing) {
  state.syncing = syncing;
  for (const selector of ['#sync-button', '#topbar-refresh', '#compact-sync']) document.querySelector(selector).classList.toggle('is-syncing', syncing);
  document.querySelector('#sync-label').textContent = syncing ? 'Syncing' : 'Sync all';
}

export function selectRange(range) {
  state.range = range;
  for (const button of document.querySelectorAll('[data-range]')) button.classList.toggle('active', button.dataset.range === String(range));
}

/** Keeps an account's last token total when one read of the same range fails. */
function keepLastTokens(payload) {
  const previous = new Map(state.snapshot.codexAccounts.map(account => [account.id, account]));
  return {
    ...payload,
    codexAccounts: payload.codexAccounts.map(account => {
      const last = previous.get(account.id);
      const reusable = !account.usageExact && payload.rangeKey === state.snapshot.rangeKey && last?.rangeTokens > 0 && Date.now() - last.usageFetchedAt < USAGE_TTL_MS;
      return reusable ? { ...account, rangeTokens: last.rangeTokens, usageFetchedAt: last.usageFetchedAt, usageStale: true } : account;
    })
  };
}

/** Newer allowances replace older ones, whichever channel delivered them. */
export function applyAllowances({ fetchedAt, codexAccounts, claudeAccounts }) {
  if (fetchedAt < (state.snapshot.allowanceFetchedAt ?? 0)) return;
  latestAllowances = { fetchedAt, codexAccounts, claudeAccounts };
  const history = new Map(state.snapshot.codexAccounts.map(account => [account.id, account]));
  state.snapshot = {
    ...state.snapshot,
    allowanceFetchedAt: fetchedAt,
    claudeAccounts,
    codexAccounts: codexAccounts.map(account => ({ ...account, rangeTokens: history.get(account.id)?.rangeTokens }))
  };
}

export async function syncUsage({ quiet = false } = {}) {
  if (state.syncing) return;
  const { range } = state;
  let superseded = false;
  setSyncing(true);
  if (!quiet) void syncAllowances(true);
  state.secondsToPoll = state.settings.pollSeconds;
  try {
    const payload = await getJson(`/api/usage?days=${range}`);
    superseded = state.range !== range;
    if (superseded) return;
    state.snapshot = keepLastTokens(payload);
    if (latestAllowances) applyAllowances(latestAllowances);
    state.syncError = false;
    // A cached answer arrives at once while the server scans for a fresh one.
    if (payload.refreshing) state.secondsToPoll = 2;
    if (!quiet) showToast(payload.refreshing ? 'Refreshing usage history. Live limits are updating.' : 'Usage refreshed');
  } catch {
    superseded = state.range !== range;
    if (superseded) return;
    // The visible snapshot stays, so the range control must match it again.
    if (state.snapshot.fetchedAt) selectRange(state.snapshot.rangeKey === 'lifetime' ? 'lifetime' : Number(state.snapshot.rangeKey));
    state.syncError = true;
    if (!quiet) showToast('Sync unavailable. Keeping the last snapshot; try again shortly.');
  } finally {
    setSyncing(false);
    if (superseded) void syncUsage({ quiet: true });
    else update();
  }
}

export function syncAllowances(force = false) {
  allowanceRequest ??= (async () => {
    const payload = await getJson(`/api/allowances${force ? '?force=1' : ''}`);
    applyAllowances(payload);
    allowanceRetryAt = payload.refreshing ? Date.now() + 1200 : Infinity;
    update({ allowancesOnly: true });
  })().catch(() => { /* The last allowances stay visible, with their age. */ }).finally(() => { allowanceRequest = null; });
  return allowanceRequest;
}

/** Drops every cached allowance after the set of enabled profiles changed. */
export function reloadAllowances() {
  latestAllowances = null;
  state.snapshot.allowanceFetchedAt = 0;
  return syncAllowances(true);
}

export function startPolling() {
  setInterval(() => {
    if (!state.paused) {
      state.secondsToPoll -= 1;
      if (state.secondsToPoll <= 0 && !state.syncing) void syncUsage({ quiet: true });
      if (state.secondsToPoll % 5 === 0 || Date.now() >= allowanceRetryAt) void syncAllowances();
    }
    renderStatus();
  }, 1000);
}
