// Claude Code's read-only get_usage control response reports utilization as a
// percentage. Only allowlisted display data crosses into Pulse's snapshots.
import { bankedResets } from './reset-credits.mjs';

const quotaWindows = [
  { key: 'five_hour', meter: 'session', label: '5 hour window', tag: '5H', windowDurationMins: 300 },
  { key: 'seven_day', meter: 'weekly_all', label: 'Weekly window', tag: '7D', windowDurationMins: 10080 }
];
const knownPlans = new Set(['Pro', 'Max', 'Team', 'Enterprise', 'Free']);
export const failureReasons = new Set(['unavailable', 'timeout', 'rate_limit', 'auth_required']);
const positive = value => Number.isFinite(value) && value > 0;

function utilizationPercent(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && !value.trim()) return null;
  const number = Number(value);
  return number >= 0 && number <= 100 ? number : null;
}

function resetSeconds(value) {
  if (typeof value === 'number') return positive(value) ? Math.floor(value) : null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value)) return null;
  const timestamp = Date.parse(value);
  return positive(timestamp) ? Math.floor(timestamp / 1000) : null;
}

function subscriptionMetadata(subscription) {
  const connected = subscription?.connected === true;
  const reported = connected && subscription.planSource === 'providerReported' && knownPlans.has(subscription.plan);
  const fetchedAt = Number(subscription?.subscriptionFetchedAt);
  return {
    connected,
    plan: reported ? subscription.plan : 'Not reported',
    planSource: reported ? 'providerReported' : 'unreported',
    subscriptionFetchedAt: connected && positive(fetchedAt) ? fetchedAt : null
  };
}

/** Newer CLIs list meters by kind; older ones key the same windows by name. */
function windowReport(rateLimits, { key, meter }) {
  const row = Array.isArray(rateLimits?.limits) && rateLimits.limits.find(limit => limit.kind === meter);
  const report = row ? { utilization: row.percent, resets_at: row.resets_at } : rateLimits?.[key];
  return report && typeof report === 'object' && !Array.isArray(report) ? report : null;
}

export function normalizeClaudeUsage(payload, { subscription = null, now = Date.now() } = {}) {
  const limits = [];
  for (const { key, meter, ...window } of quotaWindows) {
    const report = windowReport(payload?.rate_limits, { key, meter });
    if (!report) continue;
    const resetsAt = resetSeconds(report.resets_at);
    const expired = resetsAt !== null && resetsAt * 1000 <= now;
    const usedPercent = expired ? null : utilizationPercent(report.utilization);
    const remaining = usedPercent === null ? null : 100 - usedPercent;
    limits.push({
      ...window,
      remaining,
      usedPercent,
      reported: remaining !== null,
      resetsAt,
      status: expired ? 'reset_pending' : remaining === null ? 'unreported' : remaining === 0 ? 'reached' : 'available'
    });
  }

  const reported = limits.filter(window => window.reported);
  const stale = limits.some(window => window.status === 'reset_pending');
  const resets = bankedResets(payload) ?? bankedResets(payload?.rate_limits);
  let status = 'available';
  if (!reported.length) status = stale ? 'reset_pending' : 'unreported';
  else if (reported.length < limits.length) status = 'partial';
  else if (reported.some(window => window.remaining === 0)) status = 'reached';

  const result = {
    ...subscriptionMetadata(subscription),
    bankedResets: resets,
    note: 'Claude Code · provider-reported usage',
    fetchedAt: limits.length || resets !== null ? now : null,
    stale,
    status,
    unreported: !reported.length
  };
  if (limits.length) result.limits = limits;
  if (!reported.length) result.message = stale
    ? 'The reported reset has passed. Current allowance is awaiting a fresh provider snapshot.'
    : 'Claude Code has not reported a current usage allowance.';
  return result;
}

/** Re-evaluates an earlier snapshot against the clock and labels it as cached. */
export function markClaudeUsageStale(snapshot, { now = Date.now(), reason = 'unavailable' } = {}) {
  const rateLimits = {};
  for (const { key, tag } of quotaWindows) {
    const window = snapshot?.limits?.find(entry => entry.tag === tag);
    if (window) rateLimits[key] = { utilization: window.reported === true ? window.usedPercent : null, resets_at: window.resetsAt };
  }
  const result = normalizeClaudeUsage({ rate_limits: rateLimits, bankedResets: bankedResets(snapshot) }, { subscription: snapshot, now });
  for (const window of result.limits || []) if (window.reported) window.status = 'cached';
  return {
    ...result,
    fetchedAt: positive(snapshot?.fetchedAt) ? snapshot.fetchedAt : null,
    note: 'Claude Code · cached provider usage',
    stale: true,
    status: result.unreported ? result.status : 'cached',
    message: result.unreported
      ? 'Current Claude allowance needs a fresh provider snapshot.'
      : 'Showing the last provider snapshot while Claude usage is unavailable.',
    // CLI errors can contain private paths, so only known codes are forwarded.
    reason: failureReasons.has(reason) ? reason : 'unavailable'
  };
}
