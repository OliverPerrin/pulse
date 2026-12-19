import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeClaudeSubscription } from '../server/claude.mjs';

const signedIn = { loggedIn: true, authMethod: 'claude.ai', subscriptionType: 'pro' };

test('a Claude subscription is reported without exposing account identity', () => {
  const subscription = normalizeClaudeSubscription({ ...signedIn, email: 'private@example.com', orgId: 'private-org' });
  assert.equal(subscription.plan, 'Pro');
  assert.equal(subscription.planSource, 'providerReported');
  assert.equal(subscription.connected, true);
  assert.doesNotMatch(JSON.stringify(subscription), /private/);
  assert.equal(normalizeClaudeSubscription({ ...signedIn, subscriptionType: 'max' }).plan, 'Max');
});

test('logout, API-key authentication, and unknown plans never fabricate a subscription', () => {
  for (const status of [null, { ...signedIn, loggedIn: false }, { ...signedIn, authMethod: 'api_key' }, { ...signedIn, subscriptionType: 'unknown-plan' }]) {
    assert.equal(normalizeClaudeSubscription(status).planSource, 'unreported');
  }
});
