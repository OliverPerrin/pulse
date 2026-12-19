import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { addCachedUsage, addRecentClaudeUsage, addRecentCodexUsage, addUnobservedCodexUsage, projectClaudeRecord, projectCodexRecord, readCommandCodeUsage, readUsageCache, sumAccountUsage, UsageLedger } from '../server/history.mjs';
import { parseRateTable } from '../server/pricing.mjs';

const rates = parseRateTable({ 'vendor/model-a': { input_cost_per_token: 2, output_cost_per_token: 10, cache_read_input_token_cost: 1 } });
const ledgerFor = days => new UsageLedger(days, rates);
const minutesAgo = minutes => new Date(Date.now() - minutes * 60_000).toISOString();

async function home(t, files) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'pulse-history-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(directory, name)), { recursive: true });
    await writeFile(path.join(directory, name), Array.isArray(content) ? content.map(line => JSON.stringify(line)).join('\n') : JSON.stringify(content));
  }
  return directory;
}

const claudeReply = (id, usage) => ({
  type: 'assistant', timestamp: minutesAgo(1), sessionId: 'session',
  message: { id, model: 'model-a', usage, content: 'private' }
});

test('the newest version of the T3 Code usage cache is read', async t => {
  const directory = await home(t, {
    'usage-scan-cache.json': { version: 1 },
    'usage-scan-cache-v9.json': { version: 9 },
    'usage-scan-cache-v21.json': { version: 21 },
    'usage-summary-cache-v30.json': { version: 30 }
  });
  assert.equal((await readUsageCache(directory)).version, 21);
  assert.equal(await readUsageCache(path.join(directory, 'missing')), null);
});

test('cached rows are priced, deduplicated, and limited to the selected range', () => {
  const now = Date.now();
  const ledger = ledgerFor(7);
  addCachedUsage(ledger, {
    models: ['model-a'], sessions: ['one', 'two'],
    files: {
      a: { p: 'claude', r: [[now, 0, 0, 10, 4, 0, 1, 0, 'reply', null], [now - 30 * 86_400_000, 0, 1, 99, 0, 0, 0, 0, 'old', null]] },
      b: { p: 'claude', r: [[now, 0, 1, 10, 4, 0, 1, 0, 'reply', null], [now, 0, 0, 1, 0, 0, 0, 0, 'reported', 7]] },
      c: { p: 'another-tool', r: [[now, 0, 0, 500, 0, 0, 0, 0, null, null]] }
    }
  });
  const { claude } = ledger.providers;
  assert.equal(claude.tokens, 16);
  assert.equal(claude.cost, 10 * 2 + 4 * 1 + 1 * 10 + 7);
  assert.equal(claude.cacheSavings, 4);
  assert.deepEqual([...claude.sessions], ['one']);
});

test('a reply copied into a resumed Claude session is counted once', async t => {
  const usage = { input_tokens: 5, output_tokens: 1 };
  const directory = await home(t, {
    'projects/app/first.jsonl': [claudeReply('reply-1', usage)],
    'projects/app/resumed.jsonl': [claudeReply('reply-1', usage), claudeReply('reply-2', usage)]
  });
  const ledger = ledgerFor(7);
  await addRecentClaudeUsage(ledger, [{ home: directory }], 0);
  assert.equal(ledger.providers.claude.tokens, 12);
});

test('Codex transcripts attribute usage to the current model and skip already cached time', async t => {
  const record = (id, minutes) => ({ type: 'token_usage_record', timestamp: minutesAgo(minutes), payload: { response_id: id, usage: { input_tokens: 10, cached_input_tokens: 6, output_tokens: 2 } } });
  const directory = await home(t, { 'sessions/rollout.jsonl': [
    { type: 'session_meta', payload: { id: 'session' } }, record('before-model', 1),
    { type: 'turn_context', payload: { model: 'model-a' } }, record('cached', 60), record('new', 1), record('new', 1)
  ] });
  const ledger = ledgerFor(7);
  await addRecentCodexUsage(ledger, [{ home: directory }], Date.now() - 30 * 60_000);
  const { codex } = ledger.providers;
  assert.deepEqual([codex.uncachedInput, codex.cachedInput, codex.output], [4, 6, 2]);
  assert.deepEqual([...codex.sessions], ['session']);
  assert.equal([...ledger.models.values()][0].name, 'model-a');
});

test('account usage missing from transcripts is added to the days that lack it', () => {
  const ledger = ledgerFor(7);
  const [yesterday, today] = ledger.dates.slice(-2);
  ledger.add('codex', { timestamp: Date.now(), model: 'model-a', session: 's', usage: { uncachedInput: 100, cachedInput: 0, cacheCreation: 0, output: 0 } });
  const accounts = [{ id: 'a', lifetimeTokens: 900, dailyUsage: [{ startDate: today, tokens: 100 }, { startDate: yesterday, tokens: 50 }, { startDate: '2001-01-01', tokens: 999 }] }];
  const reported = sumAccountUsage(accounts, ledger.dates, false);
  assert.equal(reported.accounts[0].rangeTokens, 150);
  assert.equal(sumAccountUsage(accounts, ledger.dates, true).total, 900);

  addUnobservedCodexUsage(ledger, reported);
  const { codex } = ledger.providers;
  assert.equal(codex.tokens, 150);
  assert.equal(codex.cost, 300, 'the remainder uses the observed blended rate');
  assert.equal(codex.daily[yesterday].tokens, 50);
  assert.equal(codex.daily[today].tokens, 100);
});

test('Command Code usage without a reported cost keeps its tokens and gets an estimate', async t => {
  const directory = await home(t, {
    'projects/app/a.jsonl': [{ timestamp: minutesAgo(1), model: 'unlisted', usage: { inputTokens: 10, outputTokens: 5 } }],
    'projects/app/a.checkpoints.jsonl': [{ timestamp: minutesAgo(1), usage: { inputTokens: 999 } }]
  });
  const { detected, records } = await readCommandCodeUsage({ home: directory });
  const ledger = ledgerFor(7);
  for (const record of records) ledger.add('commandcode', record);
  ledger.estimateMissingCost('commandcode', 2);
  const { commandcode } = ledger.providers;
  assert.equal(detected, true);
  assert.equal(commandcode.tokens, 15);
  assert.equal(commandcode.cost, 30);
  assert.equal(commandcode.daily[ledger.dates.at(-1)].cost, 30);
  assert.deepEqual(await readCommandCodeUsage(undefined), { detected: false, records: [] });
});

test('projections keep attribution and usage but never conversation content', () => {
  const projections = [
    projectCodexRecord({ type: 'session_meta', payload: { id: 'session', instructions: 'private' } }),
    projectCodexRecord({ type: 'turn_context', payload: { model: 'model', instructions: 'private' } }),
    projectCodexRecord({ type: 'token_usage_record', timestamp: minutesAgo(1), payload: { response_id: 'reply', usage: { input_tokens: 10 }, content: 'private' } }),
    projectClaudeRecord(claudeReply('reply', { input_tokens: 10 }))
  ];
  assert.deepEqual(projections.map(record => record.id), ['session', undefined, 'reply', 'reply']);
  assert.ok(!JSON.stringify(projections).includes('private'));
  assert.equal(projectClaudeRecord({ type: 'user', message: { content: 'usage' } }), null);
});
