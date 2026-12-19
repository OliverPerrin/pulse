// "Explore usage patterns": activity heatmap, provider mix, token composition.
import { escapeHtml, formatCompact, formatCurrency, formatDate, formatShare } from './format.js';
import { icon } from './icons.js';
import { rangeLabel, state, sumDaily } from './state.js';

const MAX_DAYS = 90;

const card = ({ name, iconName, title, subtitle, tag, body, footer }) => `<article class="insight-card insight-${name}">
  <div class="insight-heading">${icon(iconName)}<div><h3>${title}</h3><p>${subtitle}</p></div><span class="insight-tag">${tag}</span></div>
  ${body}
  <div class="insight-foot">${footer}</div>
</article>`;

const legendRow = (color, label, value, share) => `<li>
  <span class="insight-label"><i style="background:${color}"></i>${escapeHtml(label)}</span>
  <span class="insight-amount">${value}<small>${formatShare(share)}</small></span>
</li>`;

function activityCard({ daily }, { tokens, format }) {
  const days = daily.slice(-MAX_DAYS).map(point => ({ date: point.date, cost: sumDaily(point, 'cost'), tokens: sumDaily(point, 'tokens') }));
  const value = day => day[state.metric];
  const peak = days.reduce((highest, day) => value(day) > value(highest) ? day : highest, days[0]);
  const active = days.filter(day => value(day) > 0).length;
  const columns = days.length <= 14 ? 7 : days.length <= 35 ? 10 : 15;
  const tiles = days.map(day => {
    const level = value(day) && Math.ceil(value(day) / value(peak) * 4);
    const label = `${formatDate(day.date, { weekday: 'short', year: 'numeric' })} · ${formatCompact(day.tokens)} tokens · ${formatCurrency(day.cost)} API estimate`;
    return `<span class="insight-day" data-level="${level}" tabindex="0" role="img" aria-label="${label}"><span class="insight-day-tip" aria-hidden="true">${formatDate(day.date)}<strong>${format(value(day))}</strong></span></span>`;
  });
  return card({
    name: 'activity', iconName: 'bar-chart', title: 'Activity fingerprint', tag: 'DAILY',
    subtitle: `${daily.length > MAX_DAYS ? `Latest ${MAX_DAYS} of ${daily.length} daily records` : rangeLabel()} · ${tokens ? 'token intensity' : 'API estimate intensity'}`,
    body: days.length ? `
      <div class="insight-stats">
        <div><strong>${active}<small> / ${days.length}</small></strong><span>days with recorded ${tokens ? 'tokens' : 'cost'}</span></div>
        <div><strong>${format(value(peak))}</strong><span>peak · ${formatDate(peak.date)}</span></div>
      </div>
      <div class="insight-heatmap" style="--columns:${columns}" role="group" aria-label="Daily ${tokens ? 'token' : 'API estimate'} activity. Focus each day for details.">${tiles.join('')}</div>
      <div class="insight-axis"><span>${formatDate(days[0].date)}</span><span>${formatDate(days.at(-1).date)}</span></div>`
      : '<div class="insight-empty">No daily records available for this range.</div>',
    footer: '<span>One square per daily record</span><span class="insight-key" aria-label="Intensity from low to high">Low<i data-level="1"></i><i data-level="2"></i><i data-level="3"></i><i data-level="4"></i>High</span>'
  });
}

function providerCard({ providers }, { tokens, format }) {
  const total = providers.reduce((sum, provider) => sum + provider[state.metric], 0);
  const shares = providers.map(provider => ({ ...provider, value: provider[state.metric], share: total ? provider[state.metric] / total * 100 : 0 }));
  let offset = 0;
  const segments = shares.filter(({ share }) => share > 0).map(({ name, color, value, share }) => {
    const segment = `<circle cx="80" cy="80" r="63" pathLength="100" stroke="${color}" stroke-dasharray="${share} ${100 - share}" stroke-dashoffset="${-offset}"><title>${escapeHtml(name)}: ${format(value)} · ${formatShare(share)}</title></circle>`;
    offset += share;
    return segment;
  });
  return card({
    name: 'providers', iconName: 'pie', title: 'Provider mix', tag: 'SHARE',
    subtitle: `${rangeLabel()} · ${tokens ? 'observed tokens' : 'estimated API value'}`,
    body: `<div class="insight-mix">
      <div class="insight-donut">
        <svg viewBox="0 0 160 160" role="img" aria-label="Provider allocation"><circle class="insight-donut-track" cx="80" cy="80" r="63"/>${segments.join('')}</svg>
        <div><strong>${format(total)}</strong><span>${tokens ? 'total tokens' : 'API estimate'}</span></div>
      </div>
      <ul class="insight-legend">${shares.map(({ name, color, value, share }) => legendRow(color, name, format(value), share)).join('') || '<li class="insight-empty">No provider totals available.</li>'}</ul>
    </div>`,
    footer: `<span>${!total ? 'No allocation to display in this range.' : tokens ? 'Share of reported provider tokens.' : 'API estimates are not subscription charges.'}</span>`
  });
}

function tokenCard({ summary }) {
  const { cachedInput = 0, uncachedInput = 0, cacheCreationInput = 0, output = 0, totalTokens = 0 } = summary;
  const input = cachedInput + uncachedInput + cacheCreationInput;
  const total = Math.max(totalTokens, input + output);
  const parts = [
    ['Cache reads', cachedInput, '#64dcc4'],
    ['Uncached input', uncachedInput, '#79a7ff'],
    ['Cache writes', cacheCreationInput, '#b99cff'],
    ['Output', output, '#ffad7d'],
    // Some sources report a total without saying what the tokens were.
    ...(total > input + output ? [['Unclassified', total - input - output, '#677386']] : [])
  ].map(([label, value, color]) => ({ label, value, color, share: total ? value / total * 100 : 0 }));
  return card({
    name: 'tokens', iconName: 'layers', title: 'Token anatomy', tag: 'FLOW',
    subtitle: `${rangeLabel()} · summary breakdown`,
    body: `
      <div class="insight-cache"><strong>${input ? formatShare(cachedInput / input * 100) : '—'}</strong><span>of classified input<br>read from cache</span></div>
      <div class="insight-stack" role="img" aria-label="Token composition">${parts.filter(({ value }) => value).map(({ color, label, value, share }) => `<span style="width:${share}%;background:${color}" title="${label}: ${formatCompact(value)} tokens"></span>`).join('')}</div>
      <ul class="insight-legend">${parts.map(({ label, value, color, share }) => legendRow(color, label, formatCompact(value), share)).join('')}</ul>`,
    footer: `<span>Shares of ${formatCompact(total)} reported tokens.<br>Cache rate uses reads + uncached input + writes.</span>`
  });
}

let rendered = '';

export function renderInsights() {
  const tokens = state.metric === 'tokens';
  const context = { tokens, format: tokens ? formatCompact : formatCurrency };
  const cards = [activityCard, providerCard, tokenCard].map(render => render(state.snapshot, context)).join('');
  const markup = `<div class="insights-heading"><div><span>THE BIG PICTURE</span><h2>Usage patterns<i>.</i></h2></div><small>${rangeLabel()}</small></div><div class="insights-grid">${cards}</div>`;
  // Every day is focusable, so an unchanged poll must not replace the DOM.
  if (markup === rendered) return;
  document.querySelector('#usage-insights').innerHTML = markup;
  rendered = markup;
}
