// Summary metrics, the model and day table, local sources, and recent activity.
import { escapeHtml, formatCompact, formatCurrency, formatDate, plural } from './format.js';
import { icon, providerGlyph } from './icons.js';
import { dailyValue, providerName, rangeLabel, state, sumDaily } from './state.js';

const ROWS = 6;

export function renderMetrics() {
  const { summary, daily } = state.snapshot;
  const { totalCost, totalTokens = 0, cachedInput = 0, uncachedInput = 0, cacheCreationInput = 0, output, cacheSavings } = summary;
  const input = cachedInput + uncachedInput + cacheCreationInput;
  const activeDays = daily.filter(point => sumDaily(point, 'tokens') > 0).length;
  const perDay = `${formatCompact(totalTokens / Math.max(daily.length, 1))} per calendar day`;
  const cells = entries => entries.map(([label, value, detail]) => `<div><span>${label}</span><strong>${value}</strong><small>${detail}</small></div>`).join('');

  document.querySelector('#usage-metrics').innerHTML = cells([
    ['API-equivalent usage', formatCurrency(totalCost), `${rangeLabel()} · estimated token cost`],
    ['Tokens processed', formatCompact(totalTokens), perDay],
    ['Input served from cache', input ? `${(cachedInput / input * 100).toFixed(1)}%` : '—', `${formatCompact(cachedInput)} cached input tokens`],
    ['Days with activity', `${activeDays}<small> / ${daily.length}</small>`, 'Days with observed token usage']
  ]);
  document.querySelector('#token-metrics').innerHTML = cells([
    ['Processed tokens', formatCompact(totalTokens), perDay],
    ['Cached input', formatCompact(cachedInput), 'Input tokens read from cache'],
    ['Uncached input', formatCompact(uncachedInput), `${formatCompact(cacheCreationInput)} cache-write tokens separately`],
    ['Output', formatCompact(output), 'includes reasoning & tool output'],
    ['Cache value avoided', formatCurrency(cacheSavings), 'Modeled API value, not subscription savings']
  ]);
}

function modelRows() {
  const query = state.query.toLowerCase();
  const { models, summary } = state.snapshot;
  return models
    .filter(({ name, provider }) => (state.filter === 'all' || provider === state.filter) && `${name} ${providerName(provider)}`.toLowerCase().includes(query))
    .map(model => ({
      ...model,
      mark: providerGlyph(model.provider),
      detail: providerName(model.provider),
      share: model.cost / (summary.totalCost || 1) * 100
    }));
}

function dayRows() {
  const query = state.query.toLowerCase();
  const providers = state.snapshot.providers.filter(({ id }) => state.filter === 'all' || id === state.filter);
  const total = metric => point => providers.reduce((sum, { id }) => sum + dailyValue(point, id, metric), 0);
  const days = state.snapshot.daily.toReversed()
    .filter(({ date }) => `${date} ${formatDate(date)}`.toLowerCase().includes(query))
    .map(point => ({ date: point.date, cost: total('cost')(point), tokens: total('tokens')(point) }));
  const cost = days.reduce((sum, day) => sum + day.cost, 0) || 1;
  return days.map(day => ({
    ...day,
    name: formatDate(day.date, { weekday: 'short' }),
    mark: icon('activity'),
    detail: state.filter === 'all' ? 'All providers' : providerName(state.filter),
    share: day.cost / cost * 100
  }));
}

export function renderBreakdown() {
  const noun = state.tableMode;
  const rows = noun === 'day' ? dayRows() : modelRows();
  const visible = state.expandedTable ? rows : rows.slice(0, ROWS);
  document.querySelector('#breakdown-heading').textContent = noun === 'day' ? 'Day / provider' : 'Model / provider';
  document.querySelector('#breakdown-body').innerHTML = visible.map(({ mark, name, detail, cost, share, tokens }) => `<tr>
    <td><div class="table-name">${mark}<span><strong>${escapeHtml(name)}</strong><small>${escapeHtml(detail)}</small></span></div></td>
    <td class="cost">${formatCurrency(cost)}</td>
    <td>${share.toFixed(1)}%</td>
    <td>${formatCompact(tokens)}</td>
    <td><span class="share-meter" aria-hidden="true"><i style="width:${share}%"></i></span></td>
  </tr>`).join('') || `<tr><td class="empty-row" colspan="5">No ${noun}s match this filter.</td></tr>`;

  const toggle = document.querySelector('#toggle-rows');
  toggle.hidden = rows.length <= ROWS;
  toggle.innerHTML = state.expandedTable ? 'Show fewer' : `View all ${rows.length} ${plural(rows.length, noun)} ${icon('arrow-right')}`;
}

function sparkline({ id }) {
  const values = state.snapshot.daily.slice(-30).map(point => dailyValue(point, id, 'tokens'));
  const max = Math.max(1, ...values);
  const points = values.map((value, index) => `${(index / Math.max(1, values.length - 1) * 62).toFixed(1)},${(21 - value / max * 18).toFixed(1)}`);
  return `<svg class="sparkline" viewBox="0 0 62 24" role="img" aria-label="Observed daily tokens, last ${values.length} days"><polyline points="${points.join(' ')}"/></svg>`;
}

export function renderSources() {
  document.querySelector('#sources-grid').innerHTML = state.snapshot.providers.map(provider => {
    const detected = provider.status === 'detected';
    return `<article class="source-card" style="--provider-color:${provider.color}">
      <div class="source-top">${providerGlyph(provider.id)}<span class="source-status ${detected ? '' : 'unavailable'}"><i class="status-dot"></i>${detected ? 'Detected' : 'No local data'}</span></div>
      <h3>${escapeHtml(provider.name)}</h3>
      <p>${escapeHtml(provider.source)}</p>
      <div class="source-metric"><div><strong>${formatCurrency(provider.cost)}</strong><small> API estimate</small></div>${sparkline(provider)}</div>
      <div class="source-bottom"><span>${provider.sessions === null ? 'Sessions unreported' : `${provider.sessions} observed ${plural(provider.sessions, 'session')}`}</span><span>${formatCompact(provider.tokens)} tokens</span></div>
    </article>`;
  }).join('');
}

export function renderActivity() {
  const { daily, providers } = state.snapshot;
  const days = daily.filter(point => sumDaily(point, 'tokens') > 0).slice(-5).reverse();
  document.querySelector('#activity-list').innerHTML = days.map(point => {
    const active = providers.filter(({ id }) => dailyValue(point, id, 'tokens') > 0);
    const busiest = active.reduce((top, provider) => dailyValue(point, provider.id, 'tokens') > dailyValue(point, top.id, 'tokens') ? provider : top);
    return `<div class="activity-item" style="--provider-color:${busiest.color}">${icon('activity')}
      <span><strong>${formatCompact(sumDaily(point, 'tokens'))} tokens observed</strong><small>${formatCurrency(sumDaily(point, 'cost'))} API estimate · ${active.length} ${plural(active.length, 'provider')}</small></span>
      <time>${formatDate(point.date)}</time>
    </div>`;
  }).join('') || '<p class="empty-copy">No daily activity in this period.</p>';
}
