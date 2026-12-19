import { safePercent } from './percent.js';

const surface = new URLSearchParams(window.location.search).get('surface');
export const isTray = surface === 'tray';
export const isDesktop = surface === 'desktop';

function readStored(name, fallback) {
  try { return JSON.parse(localStorage.getItem(`usage-pulse-${name}`)) ?? fallback; }
  catch { return fallback; }
}

export function writeStored(name, value) {
  try { localStorage.setItem(`usage-pulse-${name}`, JSON.stringify(value)); }
  catch { /* Storage can be unavailable in private windows. */ }
}

export const defaultSettings = { pollSeconds: 5, notifyCritical: true, notifySync: true, compactDefault: false };
const settings = { ...defaultSettings, ...readStored('settings', {}) };

export const state = {
  // `fetchedAt` stays null until the first real snapshot arrives.
  snapshot: { fetchedAt: null, providers: [], models: [], daily: [], codexAccounts: [], claudeAccounts: [], summary: {} },
  range: 30,
  metric: 'cost',
  filter: 'all',
  query: '',
  tableMode: 'model',
  expandedTable: false,
  syncing: false,
  syncError: false,
  paused: false,
  secondsToPoll: settings.pollSeconds,
  settings,
  readNotifications: new Set(readStored('read-notifications', [])),
  compactMode: isTray || (!isDesktop && settings.compactDefault)
};

export const rangeLabel = () => state.range === 'lifetime' ? 'Lifetime' : `Last ${state.range} days`;

export const providerName = id => state.snapshot.providers.find(provider => provider.id === id)?.name ?? id;

/** Daily value of one provider for the selected chart metric. */
export const dailyValue = (point, id, metric = state.metric) => point[metric === 'tokens' ? `${id}Tokens` : id] || 0;

export const sumDaily = (point, metric) =>
  state.snapshot.providers.reduce((total, { id }) => total + dailyValue(point, id, metric), 0);

const isPast = seconds => Boolean(seconds) && seconds * 1000 <= Date.now();

// Codex reports `remainingPercent` and Claude reports `remaining`. After a
// reset, the last percentage says nothing about the new window.
const normalizeWindow = window => ({
  tag: window.tag || 'LIVE',
  label: window.label || 'Current window',
  resetsAt: window.resetsAt,
  stale: window.stale,
  remaining: window.status === 'reset_pending' || isPast(window.resetsAt) ? null : safePercent(window.remainingPercent ?? window.remaining)
});

/** Every Claude and Codex account in one shape, Claude first. */
export function subscriptions() {
  const { claudeAccounts, codexAccounts } = state.snapshot;
  return [
    ...claudeAccounts.filter(account => account.connected || account.limits?.length).map(account => ({
      ...account,
      providerId: 'claude',
      tag: '✳',
      checkedAt: account.fetchedAt,
      windows: (account.limits || []).map(normalizeWindow)
    })),
    ...codexAccounts.map((account, index) => ({
      ...account,
      providerId: 'codex',
      tag: `C${index + 1}`,
      stale: account.rateStale,
      checkedAt: account.rateFetchedAt,
      windows: (account.windows || []).map(normalizeWindow)
    }))
  ];
}

/** Every reported window across accounts, lowest first. */
export const headroom = () => subscriptions()
  .flatMap(account => account.windows.map(window => ({ ...window, id: `${account.id}-${window.tag}`, profile: account.profile })))
  .filter(window => window.remaining !== null)
  .sort((a, b) => a.remaining - b.remaining);

export const upcomingResets = () => subscriptions()
  .flatMap(account => account.windows.map(window => ({ ...window, profile: account.profile })))
  .filter(window => window.resetsAt && !isPast(window.resetsAt))
  .sort((a, b) => a.resetsAt - b.resetsAt);

/** An account is only as available as its tightest window. */
export function availability({ windows, stale }) {
  const known = windows.filter(window => window.remaining !== null);
  const tightest = known.reduce((lowest, window) => window.remaining < (lowest?.remaining ?? Infinity) ? window : lowest, null);
  const remaining = tightest?.remaining ?? null;
  const uncertain = !known.length || known.length < windows.length;
  const [tone, label] = remaining === 0 ? ['depleted', 'Allowance reached']
    : stale ? ['unknown', 'Cached allowance']
      : uncertain ? ['unknown', 'Check allowance']
        : remaining < 20 ? ['low', 'Running low']
          : ['ready', 'Headroom available'];
  return { remaining, tightest, tone, label };
}

/** Provider-reported balances. Null means that no account reported any. */
export function balances() {
  const accounts = subscriptions();
  const resets = accounts.map(account => account.bankedResets).filter(Number.isSafeInteger);
  return {
    usageCredits: accounts.reduce((sum, { credits }) => sum + (credits?.hasCredits ? Math.max(0, Number(credits.balance) || 0) : 0), 0),
    bankedResets: resets.length ? resets.reduce((sum, count) => sum + count, 0) : null
  };
}

const planNames = { prolite: 'Pro Lite', pro: 'Pro', plus: 'Plus', free: 'Free', team: 'Team', business: 'Business', enterprise: 'Enterprise' };
export const planLabel = plan => planNames[String(plan).toLowerCase().replace(/[\s_-]+/g, '')]
  || String(plan || 'Unknown').replace(/[_-]/g, ' ').replace(/\b\w/g, letter => letter.toUpperCase());
