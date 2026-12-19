// Enabled provider profiles and their live allowances. Allowances refresh on
// their own channel, so a slow history scan never delays a quota card.
import { memoizeAsync } from './caches.mjs';
import { cachedClaudeAccounts, readClaudeAccounts } from './claude.mjs';
import { cachedCodexAccounts, loadCodexCache, readCodexAccounts } from './codex.mjs';
import { ttlMs } from './config.mjs';
import { createProviderRegistry } from './provider-registry.mjs';

export const registry = createProviderRegistry({ configPath: process.env.PULSE_PROVIDER_CONFIG_PATH });

let enabled = [];
let enabledKey = null;
let current = null;
let inFlight = null;
const onChange = [];

export const providersOf = kind => enabled.filter(item => item.provider === kind);

/** Runs when the set of enabled profiles changes. */
export const onProvidersChanged = callback => { onChange.push(callback); };

export async function configureProviders(rescan = false) {
  const discovered = await registry.discover(rescan);
  enabled = discovered.providers.filter(item => item.enabled);
  const key = JSON.stringify(enabled);
  if (enabledKey !== null && enabledKey !== key) {
    current = null;
    codexAccounts.clear();
    for (const callback of onChange) callback();
  }
  enabledKey = key;
  return discovered;
}

const codexAccounts = memoizeAsync(ttlMs.codex, () => readCodexAccounts(providersOf('codex')));

const snapshot = (codex, claude, fetchedAt) => ({
  codexAccounts: codex,
  claudeAccounts: claude,
  fetchedAt
});

async function readAllowances(force) {
  await configureProviders();
  const key = enabledKey;
  if (force) codexAccounts.clear();
  const [codex, claude] = await Promise.all([codexAccounts(), readClaudeAccounts(providersOf('claude'))]);
  // Null when profiles changed during the read, so the accounts are outdated.
  return key === enabledKey ? current = snapshot(codex, claude, Date.now()) : null;
}

/** Reads every enabled profile, sharing one read between concurrent callers. */
export async function refreshAllowances(force = false) {
  if (!inFlight) {
    if (!force && current && Date.now() - current.fetchedAt < ttlMs.allowances) return current;
    inFlight = readAllowances(force).finally(() => { inFlight = null; });
  }
  return await inFlight || refreshAllowances(true);
}

/** The latest evidence, immediately, while a refresh runs in the background. */
export async function getAllowances(force = false) {
  await configureProviders();
  if (!current) {
    await loadCodexCache();
    current = snapshot(cachedCodexAccounts(providersOf('codex')), await cachedClaudeAccounts(providersOf('claude')), null);
  }
  const latest = current;
  refreshAllowances(force).catch(() => {});
  return { ...latest, refreshing: Boolean(inFlight) };
}
