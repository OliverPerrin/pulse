import { DAY_MS } from './config.mjs';
import { failureReasons, markClaudeUsageStale, normalizeClaudeUsage } from './claude-usage.mjs';

const RATE_LIMIT_COOLDOWN_MS = 15 * 60_000;
const knownReason = reason => failureReasons.has(reason) ? reason : 'unavailable';
const hasExpiredWindow = (snapshot, now) => Boolean(snapshot?.limits?.some(window => window.resetsAt && window.resetsAt * 1000 <= now));

/**
 * Keeps one profile's Claude allowance current. Returns a reader that takes the
 * profile's subscription. Provider cooldowns and the last verified snapshot are
 * persisted through `save`, so both survive a restart. No credentials are kept.
 */
export function createClaudeUsageMonitor({ collect, load = async () => null, save = async () => {}, clock = Date.now, ttlMs = 60_000, maxAgeMs = DAY_MS }) {
  let initialized = null;
  let inFlight = null;
  let lastGood = null;
  let freshUntil = 0;
  let retryAt = 0;
  let reason = null;

  const persist = () => save({ version: 1, snapshot: lastGood, retryAt, reason }).catch(() => {});

  async function initialize() {
    const cached = await load().catch(() => null);
    const now = clock();
    const age = now - cached?.snapshot?.fetchedAt;
    if (cached?.version === 1 && age >= -5000 && age <= maxAgeMs) lastGood = markClaudeUsageStale(cached.snapshot, { now, reason: cached.reason });
    if (cached?.retryAt > now && cached.retryAt <= now + DAY_MS) retryAt = cached.retryAt;
    reason = knownReason(cached?.reason);
  }
  const ready = () => initialized ??= initialize();

  function view(subscription) {
    const now = clock();
    const nextRetryAt = retryAt > now ? retryAt : null;
    if (lastGood && now - lastGood.fetchedAt <= maxAgeMs) {
      const { connected, plan, planSource, subscriptionFetchedAt } = subscription;
      const snapshot = { ...lastGood, connected, plan, planSource, subscriptionFetchedAt };
      if (!reason && now < freshUntil && !hasExpiredWindow(snapshot, now)) return snapshot;
      return {
        ...markClaudeUsageStale(snapshot, { now, reason }),
        nextRetryAt,
        message: reason === 'rate_limit'
          ? 'Claude is temporarily rate-limiting usage refreshes. Showing the last verified provider snapshot.'
          : 'Showing the last verified provider snapshot while Claude usage refresh is unavailable.'
      };
    }
    return {
      ...normalizeClaudeUsage(null, { subscription, now }),
      reason: reason || 'unavailable',
      nextRetryAt,
      message: reason === 'rate_limit' ? 'Claude is temporarily rate-limiting usage refreshes. Pulse will retry after the provider cooldown.'
        : reason === 'auth_required' ? 'Claude usage requires a signed-in Claude subscription.'
          : 'Claude usage refresh is unavailable. Pulse will retry automatically.'
    };
  }

  async function refresh(subscription) {
    const response = await Promise.resolve().then(collect).catch(() => null);
    const now = clock();
    const usage = normalizeClaudeUsage(response?.payload, { subscription, now });
    if (!usage.unreported || usage.bankedResets !== null) {
      lastGood = usage;
      reason = null;
      retryAt = 0;
      freshUntil = now + ttlMs;
    } else {
      reason = knownReason(response?.reason);
      const requested = response?.retryAfterSeconds;
      const cooldown = Number.isFinite(requested) && requested > 0 ? Math.max(ttlMs, requested * 1000)
        : reason === 'rate_limit' ? RATE_LIMIT_COOLDOWN_MS : ttlMs;
      retryAt = now + Math.min(DAY_MS, cooldown);
      freshUntil = 0;
    }
    await persist();
  }

  async function read(subscription) {
    await ready();
    if (!subscription?.connected) {
      freshUntil = 0;
      // A failed CLI status probe is not a logout. Keep the verified snapshot
      // and the cooldown until the sign-in state is known.
      if (subscription?.authStatusKnown === false) {
        reason ||= 'unavailable';
        return view(lastGood && clock() - lastGood.fetchedAt <= maxAgeMs ? lastGood : subscription);
      }
      lastGood = null;
      retryAt = 0;
      reason = 'auth_required';
      await persist();
      return view(subscription || {});
    }
    const now = clock();
    const fresh = now < freshUntil && !hasExpiredWindow(lastGood, now);
    if (!inFlight && now >= retryAt && !fresh) inFlight = refresh(subscription).finally(() => { inFlight = null; });
    await inFlight;
    return view(subscription);
  }

  /** The last known state, without starting a CLI process. */
  read.peek = async () => {
    await ready();
    return view(lastGood || {});
  };
  return read;
}
