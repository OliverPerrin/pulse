// Historical token usage and estimated cost, gathered from T3 Code's usage
// cache, newer transcripts, and the totals Codex reports per account.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createJsonFileReader } from './caches.mjs';
import { DAY_MS, providerCatalog, t3DataDir } from './config.mjs';
import { buildDateRange, dateKey } from './dates.mjs';
import { cacheSavings, priceTokens } from './pricing.mjs';
import { listTranscripts, listTranscriptsIn, scanTranscript } from './transcripts.mjs';
import { count } from './util.mjs';

const tokenTotal = usage => usage.uncachedInput + usage.cachedInput + usage.cacheCreation + usage.output;
const markers = (...values) => values.map(value => Buffer.from(value));

/** Accumulates priced usage by provider, day, and model for one date range. */
export class UsageLedger {
  constructor(days, rates) {
    this.days = days;
    this.rates = rates;
    this.dates = buildDateRange(days);
    this.providers = {};
    this.models = new Map();
    for (const id of ['codex', 'claude', 'commandcode']) {
      this.providers[id] = {
        tokens: 0, cost: 0, cacheSavings: 0,
        uncachedInput: 0, cachedInput: 0, cacheCreation: 0, output: 0,
        sessions: new Set(),
        daily: Object.fromEntries(this.dates.map(date => [date, { tokens: 0, cost: 0 }]))
      };
    }
  }

  /** Records one response. Returns false when it falls outside the range. */
  add(id, { timestamp, model, session, usage, reportedCost = null }) {
    const provider = this.providers[id];
    const day = provider.daily[dateKey(timestamp)];
    if (!day) return false;
    const tokens = tokenTotal(usage);
    const cost = priceTokens(this.rates, model, usage, reportedCost);
    for (const field of ['uncachedInput', 'cachedInput', 'cacheCreation', 'output']) provider[field] += usage[field];
    provider.cacheSavings += cacheSavings(this.rates, model, usage);
    if (session) provider.sessions.add(session);
    this.addTokens(id, day, model, tokens, cost);
    return true;
  }

  addTokens(id, day, model, tokens, cost) {
    const key = `${id}\0${model}`;
    if (!this.models.has(key)) this.models.set(key, { name: model, provider: id, tokens: 0, cost: 0 });
    for (const target of [this.providers[id], day, this.models.get(key)]) {
      target.tokens += tokens;
      target.cost += cost;
    }
  }

  /** Estimates a provider's cost from a blended rate when none is known. */
  estimateMissingCost(id, costPerToken) {
    const provider = this.providers[id];
    if (provider.cost > 0) return;
    const models = [...this.models.values()].filter(model => model.provider === id);
    for (const target of [provider, ...models, ...Object.values(provider.daily)]) target.cost = target.tokens * costPerToken;
  }
}

const readCache = createJsonFileReader();

/**
 * T3 Code versions its cache by file name (usage-scan-cache-v21.json). Rows
 * have kept the same leading columns, so the newest version is used.
 */
export async function readUsageCache(directory = t3DataDir) {
  const versions = (await fs.readdir(directory).catch(() => []))
    .map(name => ({ name, match: /^usage-scan-cache(?:-v(\d+))?\.json$/.exec(name) }))
    .filter(({ match }) => match)
    .sort((a, b) => Number(b.match[1] ?? 0) - Number(a.match[1] ?? 0));
  return versions.length ? readCache(path.join(directory, versions[0].name)) : null;
}

function* cacheRows(cache) {
  for (const file of Object.values(cache?.files || {})) {
    if (file?.p !== 'codex' && file?.p !== 'claude') continue;
    for (const row of file.r || []) if (Array.isArray(row) && row.length >= 10) yield [file.p, row];
  }
}

/** The earliest cached record, and the latest for each provider. */
export function cacheCoverage(cache) {
  const coverage = { earliest: Infinity, latest: { codex: 0, claude: 0 } };
  for (const [provider, [timestamp]] of cacheRows(cache)) {
    if (!Number.isFinite(timestamp)) continue;
    if (timestamp < coverage.earliest) coverage.earliest = timestamp;
    if (timestamp > coverage.latest[provider]) coverage.latest[provider] = timestamp;
  }
  return coverage;
}

export function addCachedUsage(ledger, cache) {
  const seen = new Set();
  for (const [provider, row] of cacheRows(cache)) {
    const [timestamp, model, session, uncachedInput, cachedInput, cacheCreation, output, , responseId, reportedCost] = row;
    if (responseId && seen.has(responseId)) continue;
    const added = ledger.add(provider, {
      timestamp: Number(timestamp),
      model: cache.models?.[model] || 'unpriced',
      session: cache.sessions?.[session],
      usage: { uncachedInput: count(uncachedInput), cachedInput: count(cachedInput), cacheCreation: count(cacheCreation), output: count(output) },
      reportedCost
    });
    if (added && responseId) seen.add(responseId);
  }
}

const codexMarkers = markers('token_usage_record', 'turn_context', 'session_meta');
export function projectCodexRecord({ type, timestamp, payload }) {
  if (type === 'session_meta') return { type, id: payload?.id };
  if (type === 'turn_context') return { type, model: payload?.model };
  if (type !== 'token_usage_record' || !payload?.usage) return null;
  const { usage } = payload;
  const input = count(usage.input_tokens);
  const cachedInput = Math.min(input, count(usage.cached_input_tokens ?? usage.cache_read_input_tokens));
  const cacheCreation = count(usage.cache_write_input_tokens ?? usage.cache_creation_input_tokens);
  return {
    type,
    timestamp: Date.parse(timestamp),
    id: payload.response_id,
    usage: { uncachedInput: Math.max(0, input - cachedInput - cacheCreation), cachedInput, cacheCreation, output: count(usage.output_tokens) }
  };
}

// Resumed and forked sessions copy earlier records into a new file, so response
// ids are tracked across files.

/** Adds Codex usage recorded after `since`. */
export async function addRecentCodexUsage(ledger, accounts, since) {
  const files = await listTranscriptsIn(accounts.map(account => path.join(account.home, 'sessions')), since);
  const seen = new Set();
  for (const filePath of files) {
    let session = path.basename(filePath, '.jsonl').match(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i)?.[0] || filePath;
    let model = '';
    await scanTranscript(filePath, codexMarkers, record => {
      if (record.type === 'session_meta') session = record.id || session;
      else if (record.type === 'turn_context') model = record.model || model;
      else if (model && record.timestamp > since && !seen.has(record.id) && tokenTotal(record.usage) > 0) {
        if (!ledger.add('codex', { ...record, model, session })) return;
        if (record.id) seen.add(record.id);
      }
    }, projectCodexRecord);
  }
}

const usageMarkers = markers('usage');
export function projectClaudeRecord({ type, timestamp, uuid, sessionId, model, message }) {
  if (type !== 'assistant' || !message?.usage) return null;
  const { usage } = message;
  return {
    timestamp: Date.parse(timestamp),
    id: message.id || uuid,
    session: sessionId,
    model: String(message.model || model || '').trim(),
    usage: { uncachedInput: count(usage.input_tokens), cachedInput: count(usage.cache_read_input_tokens), cacheCreation: count(usage.cache_creation_input_tokens), output: count(usage.output_tokens) }
  };
}

/** Adds Claude usage recorded after `since`. */
export async function addRecentClaudeUsage(ledger, accounts, since) {
  const files = await listTranscriptsIn(accounts.map(account => path.join(account.home, 'projects')), since);
  const seen = new Set();
  for (const filePath of files) {
    await scanTranscript(filePath, usageMarkers, record => {
      if (!(record.timestamp > since) || !record.model || seen.has(record.id) || !tokenTotal(record.usage)) return;
      if (!ledger.add('claude', { ...record, session: record.session || path.basename(filePath, '.jsonl') })) return;
      if (record.id) seen.add(record.id);
    }, projectClaudeRecord);
  }
}

function projectCommandCodeRecord({ timestamp, model, usage }) {
  if (!usage || !Number.isFinite(Date.parse(timestamp))) return null;
  return {
    timestamp: Date.parse(timestamp),
    model: model || 'command-default',
    reportedCost: count(usage.costUsd),
    usage: { uncachedInput: count(usage.inputTokens), cachedInput: count(usage.cacheReadTokens), cacheCreation: count(usage.cacheWriteTokens), output: count(usage.outputTokens) }
  };
}

/** Every Command Code record, with the transcript it came from as its session. */
export async function readCommandCodeUsage(account) {
  if (!account) return { detected: false, records: [] };
  const files = (await listTranscripts(path.join(account.home, 'projects'))).filter(file => !file.endsWith('.checkpoints.jsonl'));
  const records = [];
  for (const session of files) {
    await scanTranscript(session, usageMarkers, record => { records.push({ ...record, session }); }, projectCommandCodeRecord);
  }
  return { detected: files.length > 0, records };
}

/** Days from the earliest known record until today, for the lifetime range. */
export function availableHistoryDays(earliestCached, accounts, commandCodeRecords, maximum) {
  let earliest = earliestCached;
  for (const { timestamp } of commandCodeRecords) earliest = Math.min(earliest, timestamp);
  for (const account of accounts) {
    for (const { startDate } of account.dailyUsage) earliest = Math.min(earliest, Date.parse(`${startDate}T12:00:00`) || Infinity);
  }
  if (!Number.isFinite(earliest)) return 90;
  return Math.min(maximum, Math.max(7, Math.ceil((Date.now() - earliest) / DAY_MS) + 1));
}

/** Tokens each Codex account reports for the range, in total and by day. */
export function sumAccountUsage(accounts, dates, lifetime) {
  const daily = Object.fromEntries(dates.map(date => [date, 0]));
  let total = 0;
  const withRange = accounts.map(({ dailyUsage, lifetimeTokens, ...account }) => {
    let rangeTokens = 0;
    for (const { startDate, tokens } of dailyUsage) {
      if (daily[startDate] === undefined) continue;
      daily[startDate] += count(tokens);
      rangeTokens += count(tokens);
    }
    if (lifetime) rangeTokens = Math.max(rangeTokens, count(lifetimeTokens));
    total += rangeTokens;
    return { ...account, rangeTokens };
  });
  return { accounts: withRange, daily, total };
}

/**
 * Adds account usage that local transcripts do not cover, such as work on
 * another computer. It is priced at the blended rate of the observed usage and
 * spread over the days where the account reports more than the transcripts.
 */
export function addUnobservedCodexUsage(ledger, reported) {
  const codex = ledger.providers.codex;
  const missing = reported.total - codex.tokens;
  if (missing <= 0) return;

  const reference = providerCatalog.find(provider => provider.id === 'codex').costPerToken;
  const costPerToken = codex.tokens > 0 ? codex.cost / codex.tokens : reference;
  if (codex.tokens > 0) codex.cacheSavings += missing * codex.cacheSavings / codex.tokens;

  let gaps = ledger.dates.map(date => ({ day: codex.daily[date], tokens: Math.max(0, reported.daily[date] - codex.daily[date].tokens) }));
  let gapTotal = gaps.reduce((sum, gap) => sum + gap.tokens, 0);
  // Without a daily breakdown, the remainder can only be shown as today's.
  if (!gapTotal) { gaps = [{ day: codex.daily[ledger.dates.at(-1)], tokens: 1 }]; gapTotal = 1; }
  for (const gap of gaps) {
    const tokens = missing * gap.tokens / gapTotal;
    if (tokens) ledger.addTokens('codex', gap.day, 'unattributed account usage', tokens, tokens * costPerToken);
  }
}
