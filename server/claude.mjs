// Claude Code subscription status and allowances for every configured profile.
import path from 'node:path';
import { memoizeAsync } from './caches.mjs';
import { readClaudeUsage } from './claude-control.mjs';
import { createClaudeUsageMonitor } from './claude-monitor.mjs';
import { claudeCachePath, homeDir, ttlMs } from './config.mjs';
import { readJson, runCommand, writeJsonAtomically } from './util.mjs';

const planNames = { pro: 'Pro', max: 'Max', team: 'Team', enterprise: 'Enterprise', free: 'Free' };
const profileEnv = account => ({ ...process.env, CLAUDE_CONFIG_DIR: account.home });

/** The CLI's status also contains identity data; only these fields may leave. */
export function normalizeClaudeSubscription(status) {
  const connected = status?.loggedIn === true && status.authMethod === 'claude.ai';
  const plan = connected ? planNames[String(status.subscriptionType || '').toLowerCase()] : null;
  return {
    connected,
    authStatusKnown: typeof status?.loggedIn === 'boolean',
    plan: plan || 'Not reported',
    planSource: plan ? 'providerReported' : 'unreported',
    subscriptionFetchedAt: connected ? Date.now() : null
  };
}

const subscriptions = memoizeAsync(ttlMs.claudeSubscription, async (_key, account) => {
  if (account.configExists === false) return normalizeClaudeSubscription({ loggedIn: false });
  const output = await runCommand(account.command, ['auth', 'status', '--json'], profileEnv(account));
  try { return normalizeClaudeSubscription(JSON.parse(output)); }
  catch { return normalizeClaudeSubscription(null); }
});

const accountKey = account => `${account.id}:${account.command}`;
const monitors = new Map();
function usageMonitor(account) {
  const key = accountKey(account);
  if (!monitors.has(key)) {
    const isDefaultHome = account.home === path.join(homeDir, '.claude');
    const cachePath = isDefaultHome ? claudeCachePath : claudeCachePath.replace(/\.json$/, `-${account.id}.json`);
    monitors.set(key, createClaudeUsageMonitor({
      collect: () => readClaudeUsage({ command: account.command, cwd: homeDir, env: profileEnv(account) }),
      load: () => readJson(cachePath),
      save: snapshot => writeJsonAtomically(cachePath, snapshot)
    }));
  }
  return monitors.get(key);
}

const readAll = (accounts, readOne) => Promise.all(accounts.map(async account => ({
  ...await readOne(account), id: account.id, profile: account.name
})));

/** Accounts from cached evidence only, for the first paint. */
export const cachedClaudeAccounts = accounts => readAll(accounts, account => usageMonitor(account).peek());

export const readClaudeAccounts = accounts => readAll(accounts, async account =>
  usageMonitor(account)(await subscriptions(accountKey(account), account)));
