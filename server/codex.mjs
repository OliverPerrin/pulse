// Live Codex allowances and account usage, read through the CLI's app-server.
import { spawn } from 'node:child_process';
import { codexCachePath, DAY_MS, homeDir } from './config.mjs';
import { bankedResets } from './reset-credits.mjs';
import { count, finitePercent, readJson, writeJsonAtomically } from './util.mjs';

const PROBE_TIMEOUT_MS = 6500;

function windowNames(minutes) {
  if (minutes === 300) return { tag: '5H', label: '5 hour window' };
  if (minutes === 10_080) return { tag: '7D', label: 'Weekly window' };
  if (!minutes) return { tag: 'LIVE', label: 'Current window' };
  const days = Math.round(minutes / 1440);
  return { tag: `${days}D`, label: `${days} day window` };
}

export function rateLimitWindow(window) {
  if (!window) return null;
  const used = finitePercent(window.usedPercent ?? window.usedPercentage ?? window.percentUsed);
  const remaining = finitePercent(window.remainingPercent ?? window.remainingPercentage ?? window.percentRemaining);
  // Some responses round used and remaining independently. Deriving used from
  // the reported remainder keeps every surface consistent.
  const remainingPercent = remaining ?? (used === null ? null : 100 - used);
  return {
    ...windowNames(Number(window.windowDurationMins)),
    remainingPercent,
    usedPercent: remainingPercent === null ? null : 100 - remainingPercent,
    reported: remainingPercent !== null,
    resetsAt: Number(window.resetsAt) || null
  };
}

export function normalizeCodexAccount(account, response) {
  const { rate, usage } = response || {};
  const snapshot = rate?.rateLimitsByLimitId?.codex || rate?.rateLimits || null;
  const resets = bankedResets(rate) ?? bankedResets(snapshot) ?? bankedResets(snapshot?.credits);
  const connected = Boolean(snapshot) || resets !== null;
  const lifetimeTokens = count(usage?.summary?.lifetimeTokens);
  // An empty daily list is only a real answer when the account has no usage.
  const usageExact = Array.isArray(usage?.dailyUsageBuckets) && (usage.dailyUsageBuckets.length > 0 || lifetimeTokens === 0);
  const now = Date.now();
  return {
    id: account.id,
    profile: account.profile,
    plan: snapshot?.planType || account.fallbackPlan,
    planSource: snapshot?.planType ? 'providerReported' : account.fallbackPlan ? 'fallback' : 'unreported',
    connected,
    exact: connected,
    rateStale: false,
    rateFetchedAt: connected ? now : null,
    windows: [rateLimitWindow(snapshot?.primary), rateLimitWindow(snapshot?.secondary)].filter(Boolean),
    credits: snapshot?.credits || null,
    bankedResets: resets,
    usageExact,
    usageStale: false,
    usageFetchedAt: usageExact ? now : null,
    dailyUsage: usageExact ? usage.dailyUsageBuckets : [],
    lifetimeTokens
  };
}

// Rate limits and usage arrive in separate responses, so the last good copy of
// each is kept independently and replaces a missing one for up to a day.
const channels = [
  { name: 'rate', exact: 'exact', stale: 'rateStale', fetchedAt: 'rateFetchedAt', fields: ['plan', 'planSource', 'connected', 'windows', 'credits', 'bankedResets', 'rateFetchedAt'] },
  { name: 'usage', exact: 'usageExact', stale: 'usageStale', fetchedAt: 'usageFetchedAt', fields: ['dailyUsage', 'lifetimeTokens', 'usageFetchedAt'] }
];
const lastGood = new Map();
let cacheLoaded = null;

export function loadCodexCache() {
  cacheLoaded ??= readJson(codexCachePath).then(stored => {
    for (const [id, snapshot] of Object.entries(stored?.accounts || {})) {
      if (Number(snapshot?.updatedAt) >= Date.now() - DAY_MS) lastGood.set(id, snapshot);
    }
  });
  return cacheLoaded;
}

function currentWindow(window, now, rateStale) {
  const expired = Number(window.resetsAt) > 0 && Number(window.resetsAt) * 1000 <= now;
  const reported = finitePercent(window.remainingPercent) !== null;
  // After a reset the old percentage is history. Keep it as context, but wait
  // for a new report instead of assuming a full refill.
  if (expired) return { ...window, reported: false, status: 'reset_pending', lastKnownRemainingPercent: window.remainingPercent, remainingPercent: null, usedPercent: null };
  return { ...window, reported, status: !reported ? 'unreported' : rateStale ? 'cached' : 'current' };
}

export function stabilizeCodexAccount(account) {
  const now = Date.now();
  const cached = lastGood.get(account.id);
  const next = { updatedAt: account.exact || account.usageExact ? now : cached?.updatedAt };
  const stabilized = { ...account };
  for (const { name, exact, stale, fetchedAt, fields } of channels) {
    if (account[exact]) {
      next[name] = Object.fromEntries(fields.map(field => [field, account[field]]));
    } else if (Number(cached?.[name]?.[fetchedAt]) >= now - DAY_MS) {
      next[name] = cached[name];
      Object.assign(stabilized, cached[name], { [stale]: true });
    }
  }
  lastGood.set(account.id, next);
  stabilized.windows = stabilized.windows.map(window => currentWindow(window, now, stabilized.rateStale));
  return stabilized;
}

/** Asks one profile's CLI for limits and usage. Never rejects. */
export function readCodexAccount(account, { spawnImpl = spawn } = {}) {
  return new Promise(resolve => {
    const result = {};
    let child;
    let timeout;
    let buffer = '';
    let finished = false;

    const finish = () => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      child?.kill('SIGTERM');
      resolve(normalizeCodexAccount(account, result));
    };
    const send = message => child.stdin.write(`${JSON.stringify(message)}\n`);
    const receive = message => {
      if (message.id === 1) {
        send({ method: 'initialized', params: {} });
        send({ id: 2, method: 'account/rateLimits/read', params: null });
        send({ id: 3, method: 'account/usage/read', params: null });
      }
      if (message.id === 2) result.rate = message.result || null;
      if (message.id === 3) result.usage = message.result || null;
      if ('rate' in result && 'usage' in result) finish();
    };

    try {
      child = spawnImpl(account.command || process.env.CODEX_BIN || 'codex', ['app-server', '--listen', 'stdio://'], {
        // A packaged app's own directory is inside app.asar, which a child
        // process cannot use. The home folder always exists.
        cwd: homeDir,
        env: { ...process.env, CODEX_HOME: account.home },
        stdio: ['pipe', 'pipe', 'ignore']
      });
    } catch {
      finish();
      return;
    }
    timeout = setTimeout(finish, PROBE_TIMEOUT_MS);
    child.on('error', finish);
    child.on('close', finish);
    child.stdin.on('error', finish);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      const lines = (buffer + chunk).split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        // Some CLI builds print diagnostics between JSON messages.
        try { receive(JSON.parse(line)); } catch { /* Not a protocol message. */ }
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'usage-pulse', version: '0.1.0' }, capabilities: { experimentalApi: true } } });
  });
}

/** Accounts from cached evidence only, for the first paint. */
export function cachedCodexAccounts(accounts) {
  return accounts.map(account => stabilizeCodexAccount(normalizeCodexAccount(account, null)));
}

export async function readCodexAccounts(accounts) {
  await loadCodexCache();
  const live = await Promise.all(accounts.map(account => account.configExists === false ? normalizeCodexAccount(account, null) : readCodexAccount(account)));
  const stabilized = live.map(stabilizeCodexAccount);
  await writeJsonAtomically(codexCachePath, { version: 1, accounts: Object.fromEntries(lastGood) }).catch(() => {});
  return stabilized;
}
