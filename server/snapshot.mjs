// Assembles the history payload the dashboard renders for one date range.
import { onProvidersChanged, providersOf, refreshAllowances } from './allowances.mjs';
import { createJsonFileReader, createSnapshotReader } from './caches.mjs';
import { DAY_MS, LIFETIME_DAYS, modelRatesPath, providerCatalog, ttlMs } from './config.mjs';
import { addCachedUsage, addRecentClaudeUsage, addRecentCodexUsage, addUnobservedCodexUsage, availableHistoryDays, cacheCoverage, readCommandCodeUsage, readUsageCache, sumAccountUsage, UsageLedger } from './history.mjs';
import { openCodeStats } from './opencode.mjs';
import { parseRateTable } from './pricing.mjs';
import { clamp } from './util.mjs';

const readRates = createJsonFileReader();
const catalog = Object.fromEntries(providerCatalog.map(provider => [provider.id, provider]));
const sum = (items, field) => items.reduce((total, item) => total + (item?.[field] || 0), 0);

// `opencode stats` prints one total per range, so each day shows the average.
function openCodeUsage(stats, dates) {
  const tokens = stats?.tokens ?? 0;
  const cost = tokens * catalog.opencode.costPerToken;
  const average = { tokens: tokens / dates.length, cost: cost / dates.length };
  return { tokens, cost, daily: Object.fromEntries(dates.map(date => [date, average])) };
}

async function buildSnapshot(range) {
  const startedAt = Date.now();
  const lifetime = range === 'lifetime';
  const requestedDays = lifetime ? LIFETIME_DAYS : Number(range);
  const allowances = await refreshAllowances();
  const [cache, rates, commandCode, openCode] = await Promise.all([
    readUsageCache(),
    readRates(modelRatesPath),
    readCommandCodeUsage(providersOf('commandcode')[0]),
    openCodeStats(String(requestedDays))
  ]);

  const coverage = cacheCoverage(cache);
  const days = lifetime ? availableHistoryDays(coverage.earliest, allowances.codexAccounts, commandCode.records, LIFETIME_DAYS) : requestedDays;
  const ledger = new UsageLedger(days, parseRateTable(rates?.document));
  const since = provider => Math.max(startedAt - days * DAY_MS, coverage.latest[provider]);
  addCachedUsage(ledger, cache);
  for (const record of commandCode.records) ledger.add('commandcode', record);
  await Promise.all([
    addRecentCodexUsage(ledger, providersOf('codex'), since('codex')),
    addRecentClaudeUsage(ledger, providersOf('claude'), since('claude'))
  ]);
  const codexReported = sumAccountUsage(allowances.codexAccounts, ledger.dates, lifetime);
  addUnobservedCodexUsage(ledger, codexReported);
  ledger.estimateMissingCost('commandcode', catalog.commandcode.costPerToken);

  const { codex, claude, commandcode } = ledger.providers;
  const opencode = openCodeUsage(openCode, ledger.dates);
  // Detection means a local source was observed, not that sign-in was checked.
  // A source that does not count sessions reports null, never zero.
  const sources = {
    codex: {
      usage: codex,
      detected: codex.sessions.size > 0 || coverage.latest.codex > 0 || allowances.codexAccounts.some(account => account.connected),
      label: `${allowances.codexAccounts.length} Codex accounts · T3 pricing`
    },
    claude: {
      usage: claude,
      detected: claude.sessions.size > 0 || coverage.latest.claude > 0 || allowances.claudeAccounts.some(account => account.connected),
      label: 'Local transcripts · T3 pricing'
    },
    commandcode: { usage: commandcode, detected: commandCode.detected, label: 'Local transcript usage' },
    cursor: { detected: providersOf('cursor').length > 0, label: 'Token telemetry unavailable' },
    opencode: { usage: opencode, detected: Boolean(openCode), label: 'OpenCode stats', sessions: openCode?.sessions }
  };

  const providers = providerCatalog.map(({ costPerToken, ...provider }) => {
    const { usage, detected, label, sessions = detected ? usage?.sessions?.size : null } = sources[provider.id];
    return { ...provider, tokens: usage?.tokens ?? 0, cost: usage?.cost ?? 0, source: label, status: detected ? 'detected' : 'unavailable', sessions: sessions ?? null };
  });
  const daily = ledger.dates.map(date => {
    const point = { date };
    for (const { id } of providerCatalog) {
      const usage = sources[id].usage?.daily[date];
      point[id] = usage?.cost ?? 0;
      point[`${id}Tokens`] = usage?.tokens ?? 0;
    }
    return point;
  });
  const models = [...ledger.models.values()];
  if (opencode.tokens) models.push({ name: 'All OpenCode models', provider: 'opencode', tokens: opencode.tokens, cost: opencode.cost });

  const measured = [codex, claude, commandcode, openCode];
  return {
    fetchedAt: Date.now(),
    syncDurationMs: Date.now() - startedAt,
    allowanceFetchedAt: allowances.fetchedAt,
    rangeDays: days,
    rangeKey: range,
    codexAccounts: codexReported.accounts,
    claudeAccounts: allowances.claudeAccounts,
    providers,
    daily,
    models: models.sort((a, b) => b.cost - a.cost),
    summary: {
      totalCost: sum(providers, 'cost'),
      totalTokens: sum(providers, 'tokens'),
      cachedInput: sum(measured, 'cachedInput'),
      uncachedInput: sum(measured, 'uncachedInput'),
      cacheCreationInput: sum(measured, 'cacheCreation'),
      output: sum(measured, 'output'),
      cacheSavings: codex.cacheSavings + claude.cacheSavings,
      sessions: sum(providers, 'sessions')
    }
  };
}

const snapshots = createSnapshotReader({ ttlMs: ttlMs.history, load: buildSnapshot });
onProvidersChanged(() => {
  snapshots.clear();
  openCodeStats.clear();
});

/** History for 7 to 90 days, or 'lifetime'. Defaults to 30 days. */
export function getSnapshot(days) {
  return snapshots(String(days).toLowerCase() === 'lifetime' ? 'lifetime' : String(clamp(Number(days) || 30, 7, 90)));
}
