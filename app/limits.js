// The "Current allowance" section: one card per subscription, then the local
// tools that cannot report an allowance, then upcoming resets.
import { escapeHtml, formatAge, formatCompact, formatResetDate, plural, resetLabel } from './format.js';
import { icon, providerGlyph } from './icons.js';
import { percentLabel, roundPercent } from './percent.js';
import { availability, balances, planLabel, state, subscriptions, upcomingResets } from './state.js';

export function bankedResetBadge({ bankedResets, stale }, className = '') {
  if (!Number.isSafeInteger(bankedResets)) return '';
  return `<span class="banked-reset-badge ${bankedResets ? 'has-resets' : ''} ${className}" title="${stale ? 'Cached provider-reported' : 'Provider-reported'} reset balance">
    ${icon('refresh')}<strong>${bankedResets}</strong> banked ${plural(bankedResets, 'reset')}${stale ? ' · cached' : ''}
  </span>`;
}

const fact = (label, value, note = '') =>
  `<div><span>${label}</span><strong>${value}</strong>${note && `<small>${note}</small>`}</div>`;

function accountFacts(account) {
  const banked = fact('Banked resets', account.bankedResets ?? 'Not reported');
  if (account.providerId === 'claude') {
    const notes = [account.note || 'Claude subscription', account.message, account.nextRetryAt && `Next refresh ${formatResetDate(account.nextRetryAt / 1000)}`];
    return `<div class="subscription-facts">${banked}</div>${notes.filter(Boolean).map(note => `<p>${escapeHtml(note)}</p>`).join('')}`;
  }
  const { credits, usageExact, usageStale } = account;
  return `<div class="subscription-facts">
    ${fact('Selected-period tokens', usageExact || usageStale ? formatCompact(account.rangeTokens) : 'Not reported', usageStale ? 'Cached usage' : '')}
    ${fact('Usage credits', credits?.unlimited ? 'Unlimited' : credits?.hasCredits && credits.balance != null ? formatCompact(credits.balance) : 'None reported')}
    ${banked}
    ${fact('Connection', account.connected ? 'Connected' : 'Unavailable')}
  </div>`;
}

function allowanceRing(remaining) {
  const label = remaining === null ? 'Remaining allowance not reported' : `${roundPercent(remaining)} percent remaining in the lowest reported window`;
  return `<div class="allowance-ring" role="img" aria-label="${label}">
    <svg viewBox="0 0 120 120" aria-hidden="true"><circle class="ring-track" cx="60" cy="60" r="51"/><circle class="ring-value" cx="60" cy="60" r="51" pathLength="100" stroke-dasharray="${remaining ?? 0} 100"/></svg>
    <strong>${remaining === null ? '—' : `${roundPercent(remaining)}<small>%</small>`}</strong>
  </div>`;
}

function limitWindow({ label, remaining, resetsAt }) {
  const name = escapeHtml(label);
  const meter = remaining === null ? 'role="img"' : `role="meter" aria-valuenow="${remaining}" aria-valuemin="0" aria-valuemax="100"`;
  const tone = remaining === null ? 'unknown' : remaining < 20 ? 'low' : '';
  return `<div class="limit-window ${tone}">
    <div class="limit-window-top"><span>${name}</span><strong>${remaining === null ? 'Not reported' : `${percentLabel(remaining)} left`}</strong></div>
    <div class="limit-window-track" aria-label="${name} remaining" ${meter}><span style="width:${remaining ?? 0}%"></span></div>
    <div class="limit-window-reset">${resetLabel(resetsAt)}</div>
    ${resetsAt ? `<time class="limit-window-reset">${formatResetDate(resetsAt)}</time>` : ''}
  </div>`;
}

function subscriptionCard(account) {
  const { remaining, tone, label, tightest } = availability(account);
  const claude = account.providerId === 'claude';
  const configured = account.planSource === 'fallback';
  const planSource = configured ? 'Configured plan' : account.planSource === 'providerReported' ? 'Provider-reported subscription' : 'Subscription not reported';
  const status = account.stale ? 'Cached limits' : (claude ? account.checkedAt : account.exact) ? 'Provider reported' : 'Partial snapshot';
  return `<article class="subscription-card ${tone} ${account.providerId}" data-account="${escapeHtml(account.id)}">
    <div class="subscription-top">
      <span class="account-tag">${account.tag}</span>
      <span class="account-name"><strong>${claude ? 'Claude Code' : 'Codex'}</strong><small>${escapeHtml(account.profile)}</small></span>
      <span class="account-plan" title="${planSource}">${escapeHtml(planLabel(account.plan))}${configured ? ' · configured' : ''}</span>
    </div>
    <div class="subscription-hero">${allowanceRing(remaining)}
      <div class="allowance-copy"><span class="allowance-state"><i></i>${label}</span><strong>${escapeHtml(tightest?.label ?? 'No current window')}</strong>${bankedResetBadge(account)}</div>
    </div>
    <div class="limit-windows">${account.windows.map(limitWindow).join('') || '<p class="empty-copy">No current allowance reported.</p>'}</div>
    <details class="subscription-details"><summary>${status} · Last checked ${formatAge(account.checkedAt)}</summary>${accountFacts(account)}</details>
  </article>`;
}

const noAccounts = `<div class="provider-empty">${icon('plus')}
  <h3>Bring your coding tools together.</h3>
  <p>Add a signed-in Codex or Claude profile to see live capacity and resets.</p>
  <button class="secondary-button" type="button" data-open-providers>Connect providers</button>
</div>`;

function renderSubscriptions(accounts) {
  const container = document.querySelector('#subscriptions');
  const expanded = new Set([...container.querySelectorAll('details[open]')].map(detail => detail.parentElement.dataset.account));
  container.innerHTML = accounts.map(subscriptionCard).join('') || noAccounts;
  for (const card of container.querySelectorAll('[data-account]')) {
    if (expanded.has(card.dataset.account)) card.querySelector('details').open = true;
  }
}

function renderCapacity(ready, nextReset) {
  const { bankedResets } = balances();
  document.querySelector('#capacity-summary').innerHTML = `
    <div><span class="status-dot"></span><strong>${ready}</strong><span>${plural(ready, 'account')} with headroom</span></div>
    <div>${icon('clock')}<span>Next reset</span><strong>${nextReset ? resetLabel(nextReset.resetsAt).replace('resets ', '') : 'Not reported'}</strong></div>
    ${bankedResets === null ? '' : `<div>${icon('refresh')}<strong>${bankedResets}</strong><span>banked ${plural(bankedResets, 'reset')}</span></div>`}`;
}

// These tools keep usage locally but expose no allowance to read.
const unreportedTools = {
  opencode: { note: 'Connected API providers set the limits', plan: 'BYOK', message: 'Check the allowance of the API provider connected to OpenCode.' }
};
const unreportedDefault = {
  note: 'Local adapter',
  plan: 'Not reported',
  message: 'This adapter has not reported a current subscription or allowance. Check the provider’s account page for details.'
};

function toolCard({ id, name, color }) {
  const { note, plan, message } = unreportedTools[id] ?? unreportedDefault;
  return `<article class="tool-card" style="--provider-color:${color}">
    <div class="tool-card-top">${providerGlyph(id)}<span><strong>${escapeHtml(name)}</strong><small>${note}</small></span><span class="tool-plan">${plan}</span></div>
    <div class="tool-allowance"><span>—</span><div><strong>Allowance not reported</strong><p>${message}</p></div></div>
  </article>`;
}

const availabilityChip = (tone, count, label) => `<span class="availability-chip ${tone}"><i></i><strong>${count}</strong> ${label}</span>`;

function renderResets(counts, resets) {
  const events = resets.slice(0, 3).map((window, index) => `<div class="reset-event">
    <i>0${index + 1}</i>
    <span><strong>${escapeHtml(window.profile)} <b>${escapeHtml(window.tag)}</b></strong><small>${formatResetDate(window.resetsAt)}</small></span>
  </div>`);
  document.querySelector('#reset-overview').innerHTML = `
    <div class="availability-summary">
      ${availabilityChip('ready', counts.ready, 'with headroom')}${availabilityChip('depleted', counts.depleted, 'at limit')}${counts.unknown ? availabilityChip('unknown', counts.unknown, 'to check') : ''}
      <span class="reset-note">Current allowances · independent of date range</span>
    </div>
    ${events.length ? `<div class="reset-timeline"><span class="reset-timeline-label">${icon('clock')} Upcoming resets</span>${events.join('')}</div>`
      : '<div class="reset-timeline empty-copy">Reset times appear when reported by an account.</div>'}`;
}

export function renderLimits() {
  const accounts = subscriptions();
  const resets = upcomingResets();
  const counts = { ready: 0, depleted: 0, unknown: 0 };
  for (const account of accounts) {
    const { tone } = availability(account);
    counts[tone === 'low' ? 'ready' : tone] += 1;
  }
  renderCapacity(counts.ready, resets[0]);
  renderSubscriptions(accounts);
  renderResets(counts, resets);
  document.querySelector('#subscription-count').textContent = `${accounts.length} ${plural(accounts.length, 'subscription')}`;
  document.querySelector('#other-tools').innerHTML = state.snapshot.providers.filter(({ id }) => id !== 'codex' && id !== 'claude').map(toolCard).join('');
}
