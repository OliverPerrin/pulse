import assert from 'node:assert/strict';
import test from 'node:test';
import { createClaudeUsageMonitor } from '../server/claude-monitor.mjs';
import { normalizeClaudeUsage } from '../server/claude-usage.mjs';

const start = Date.parse('2026-09-30T01:00:00Z');
const subscription = { connected: true, plan: 'Pro', planSource: 'providerReported', subscriptionFetchedAt: start };
const signedOut = { connected: false, plan: 'Not reported', planSource: 'unreported' };
const payload = { rate_limits: {
  five_hour: { utilization: 47, resets_at: '2026-09-30T05:30:00Z' },
  seven_day: { utilization: 4, resets_at: '2026-10-04T21:00:00Z' }
} };
const snapshotAt = now => normalizeClaudeUsage(payload, { subscription, now });

/** A monitor with a movable clock that counts provider requests. */
function setup({ now = start, cached = null, respond = async () => ({ payload }) } = {}) {
  const state = { now, calls: 0, saved: null };
  state.read = createClaudeUsageMonitor({
    load: async () => cached && { version: 1, ...cached },
    save: async value => { state.saved = value; },
    clock: () => state.now,
    collect: () => { state.calls += 1; return respond(); }
  });
  return state;
}

test('live allowance fetches collapse and refresh independently of historical range', async () => {
  let finish;
  const monitor = setup({ respond: () => new Promise(resolve => { finish = resolve; }) });
  const reads = [monitor.read(subscription), monitor.read(subscription)];
  await new Promise(resolve => setImmediate(resolve));
  finish({ payload });
  const [first] = await Promise.all(reads);
  assert.equal(monitor.calls, 1);
  assert.equal(first.limits[0].remaining, 53);
  monitor.now += 30_000;
  assert.equal((await monitor.read(subscription)).stale, false);
  assert.equal(monitor.calls, 1);
});

test('a provider cooldown survives a restart and keeps the verified snapshot', async () => {
  const limited = setup({ cached: { snapshot: snapshotAt(start) }, respond: async () => ({ reason: 'rate_limit', retryAfterSeconds: 1200 }) });
  const first = await limited.read(subscription);
  assert.equal(first.stale, true);
  assert.equal(first.limits[0].remaining, 53);
  assert.equal(first.nextRetryAt, start + 1_200_000);

  const restarted = setup({ now: start + 100_000, cached: limited.saved });
  assert.equal((await restarted.read(subscription)).limits[1].remaining, 96);
  assert.equal(restarted.calls, 0);
  restarted.now = start + 1_200_001;
  assert.equal((await restarted.read(subscription)).stale, false);
  assert.equal(restarted.calls, 1);
});

test('elapsed windows are unknown during cooldown, while an active weekly window is retained', async () => {
  const monitor = setup({
    now: Date.parse('2026-09-30T06:00:00Z'),
    cached: { snapshot: snapshotAt(start), retryAt: start + 8 * 3_600_000, reason: 'rate_limit' }
  });
  const result = await monitor.read(subscription);
  assert.equal(result.limits[0].remaining, null);
  assert.equal(result.limits[1].remaining, 96);
  assert.equal(result.fetchedAt, start);
  assert.equal(monitor.calls, 0);
});

test('old cache, missing auth and failed fetches never fabricate full allowance', async () => {
  const monitor = setup({ cached: { snapshot: snapshotAt(start - 2 * 86_400_000) }, respond: async () => { throw new Error('private diagnostic'); } });
  const result = await monitor.read(subscription);
  assert.equal(result.limits, undefined);
  assert.equal(result.unreported, true);
  assert.ok(!JSON.stringify(result).includes('private diagnostic'));
  assert.equal((await monitor.read(signedOut)).limits, undefined);
  assert.equal(monitor.calls, 1);
});

test('a transient auth-status failure preserves verified allowance and provider cooldown', async () => {
  const monitor = setup({ cached: { snapshot: snapshotAt(start), retryAt: start + 900_000, reason: 'rate_limit' } });
  const unknown = await monitor.read({ ...signedOut, authStatusKnown: false });
  assert.equal(unknown.limits[0].remaining, 53);
  assert.equal(unknown.stale, true);
  assert.equal(unknown.nextRetryAt, start + 900_000);
  monitor.now += 100_000;
  assert.equal((await monitor.read(subscription)).limits[1].remaining, 96);
  assert.equal(monitor.calls, 0);

  assert.equal((await monitor.read({ ...signedOut, authStatusKnown: true })).limits, undefined);
  await monitor.read(subscription);
  assert.equal(monitor.calls, 1);
});

test('peek returns cached reset evidence without starting a provider probe', async () => {
  const snapshot = normalizeClaudeUsage({ ...payload, bankedResets: 2 }, { now: start, subscription });
  const monitor = setup({ now: start + 1000, cached: { snapshot } });
  const cached = await monitor.read.peek();
  assert.equal(cached.bankedResets, 2);
  assert.equal(cached.fetchedAt, start);
  assert.equal(cached.stale, true);
  assert.equal(monitor.calls, 0);
});
