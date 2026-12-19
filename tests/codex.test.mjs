import assert from 'node:assert/strict';
import test from 'node:test';
import { homeDir } from '../server/config.mjs';
import { normalizeCodexAccount, rateLimitWindow, readCodexAccount, stabilizeCodexAccount } from '../server/codex.mjs';

const futureReset = () => Math.floor(Date.now() / 1000) + 3600;
const accountFixture = (id, windows = []) => ({
  id, profile: id, plan: 'plus', planSource: 'providerReported', connected: true,
  exact: true, rateFetchedAt: Date.now(), usageExact: true, usageFetchedAt: Date.now(),
  dailyUsage: [], lifetimeTokens: 0, windows
});

test('Codex probes run from a real directory and contain synchronous launch failures', async () => {
  let options;
  const spawnImpl = (_command, _args, supplied) => {
    options = supplied;
    throw Object.assign(new Error('spawn ENOTDIR'), { code: 'ENOTDIR' });
  };
  const result = await readCodexAccount({ id: 'missing', profile: '.missing', home: '/profiles/work', fallbackPlan: 'plus' }, { spawnImpl });
  assert.equal(options.cwd, homeDir);
  assert.equal(options.env.CODEX_HOME, '/profiles/work');
  assert.equal(result.connected, false);
  assert.deepEqual(result.windows, []);
});

test('an account without a reported or configured plan stays unknown', () => {
  const account = normalizeCodexAccount({ id: 'new-user', profile: '.codex' }, null);
  assert.equal(account.plan, undefined);
  assert.equal(account.planSource, 'unreported');
  assert.deepEqual(account.windows, []);
});

test('quota normalization distinguishes missing allowance, exhaustion, and a positive fraction', () => {
  for (const value of [null, undefined, '', ' ', false, 'unknown']) {
    const window = rateLimitWindow({ windowDurationMins: 300, remainingPercent: value });
    assert.equal(window.remainingPercent, null);
    assert.equal(window.usedPercent, null);
    assert.equal(window.reported, false);
  }
  assert.equal(rateLimitWindow({ usedPercent: 100 }).remainingPercent, 0);
  assert.equal(rateLimitWindow({ remainingPercent: 0, usedPercent: 10 }).remainingPercent, 0);
  assert.equal(rateLimitWindow({ remainingPercent: 0.2, usedPercent: 100 }).remainingPercent, 0.2);
});

test('an unavailable provider does not fabricate a full quota window', () => {
  const account = normalizeCodexAccount({ id: 'missing', profile: '.missing', fallbackPlan: 'plus' }, null);
  assert.equal(account.connected, false);
  assert.equal(account.planSource, 'fallback');
  assert.deepEqual(account.windows, []);
});

test('crossing a reset makes the previous percentage historical', () => {
  const oldWindow = rateLimitWindow({ windowDurationMins: 300, remainingPercent: 0, resetsAt: Math.floor(Date.now() / 1000) - 1 });
  const result = stabilizeCodexAccount(accountFixture('reset-expired-test', [oldWindow]));
  assert.equal(result.windows[0].status, 'reset_pending');
  assert.equal(result.windows[0].remainingPercent, null);
  assert.equal(result.windows[0].lastKnownRemainingPercent, 0);
  assert.equal(result.windows[0].reported, false);
  assert.equal(oldWindow.remainingPercent, 0, 'source snapshot is not mutated');
});

test('a transient fetch failure preserves recent quota and usage with cached labels', () => {
  const id = 'recent-cache-test';
  const original = accountFixture(id, [rateLimitWindow({ remainingPercent: 37, resetsAt: futureReset() })]);
  stabilizeCodexAccount(original);
  const unavailable = normalizeCodexAccount({ id, profile: id, fallbackPlan: 'free' }, null);
  const result = stabilizeCodexAccount(unavailable);
  assert.equal(result.windows[0].remainingPercent, 37);
  assert.equal(result.windows[0].status, 'cached');
  assert.equal(result.rateStale, true);
  assert.equal(result.usageStale, true);
  assert.equal(result.plan, 'plus');
});

test('fresh usage does not keep an expired rate cache alive, or vice versa', () => {
  const expired = Date.now() - 25 * 60 * 60 * 1000;
  const staleRateId = 'old-rate-cache-test';
  stabilizeCodexAccount({ ...accountFixture(staleRateId, [rateLimitWindow({ remainingPercent: 75 })]), rateFetchedAt: expired });
  const rateResult = stabilizeCodexAccount(normalizeCodexAccount({ id: staleRateId, profile: staleRateId }, null));
  assert.deepEqual(rateResult.windows, []);
  assert.equal(rateResult.rateStale, false);
  assert.equal(rateResult.usageStale, true);

  const staleUsageId = 'old-usage-cache-test';
  stabilizeCodexAccount({ ...accountFixture(staleUsageId, [rateLimitWindow({ remainingPercent: 75 })]), usageFetchedAt: expired });
  const usageResult = stabilizeCodexAccount(normalizeCodexAccount({ id: staleUsageId, profile: staleUsageId }, null));
  assert.equal(usageResult.windows[0].remainingPercent, 75);
  assert.equal(usageResult.rateStale, true);
  assert.equal(usageResult.usageStale, false);
});
