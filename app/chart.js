// The daily usage chart, its totals, and the hover tooltip.
import { escapeHtml, formatCompact, formatCurrency, formatDate } from './format.js';
import { providerGlyph } from './icons.js';
import { dailyValue, rangeLabel, state } from './state.js';

const WIDTH = 760;
const TOP = 24;
const BOTTOM = 240;

const formatMetric = (value, digits) => state.metric === 'cost' ? formatCurrency(value, digits) : formatCompact(value);
const swatch = color => `<i class="legend-dot" style="background:${color}"></i>`;

/**
 * A monotone cubic path: it rounds peaks without rising above or dropping
 * below the measured values between adjacent days.
 */
function smoothPath(points) {
  const at = (x, y) => `${x.toFixed(2)} ${y.toFixed(2)}`;
  if (!points.length) return '';
  const slopes = points.slice(1).map((next, index) => (next.y - points[index].y) / (next.x - points[index].x));
  const tangents = points.map((_, index) => {
    const before = slopes[index - 1] ?? slopes[index];
    const after = slopes[index] ?? before;
    return before * after <= 0 ? 0 : 2 * before * after / (before + after);
  });
  return points.slice(1).reduce((path, next, index) => {
    const point = points[index];
    const third = (next.x - point.x) / 3;
    return `${path} C ${at(point.x + third, point.y + tangents[index] * third)}, ${at(next.x - third, next.y - tangents[index + 1] * third)}, ${at(next.x, next.y)}`;
  }, `M ${at(points[0].x, points[0].y)}`);
}

function renderTotals({ providers, daily, summary }) {
  const tokens = state.metric === 'tokens';
  const total = tokens ? summary.totalTokens : summary.totalCost;
  document.querySelector('#chart-title').textContent = tokens ? 'Daily tokens' : 'Daily cost';
  document.querySelector('#chart-total').textContent = formatMetric(total);
  document.querySelector('#chart-total-label').textContent = tokens ? 'observed tokens' : 'API estimate';
  document.querySelector('#chart-basis').textContent = tokens ? 'Observed' : 'API estimate';
  document.querySelector('#chart-basis-detail').textContent = tokens ? 'in the selected period' : 'from observed tokens';
  document.querySelector('#date-range').textContent = daily.length ? `${formatDate(daily[0].date)} — ${formatDate(daily.at(-1).date)}` : rangeLabel();
  document.querySelector('#chart-legend').innerHTML = providers.map(({ color, shortName }) => `<span class="legend-item">${swatch(color)}${escapeHtml(shortName)}</span>`).join('');
  document.querySelector('#provider-breakdown').innerHTML = providers.map(provider => {
    const share = provider[state.metric] / (total || 1) * 100;
    const detail = tokens ? `${share.toFixed(1)}% of tokens · ${formatCurrency(provider.cost)} API estimate` : `${share.toFixed(1)}% of cost · ${formatCompact(provider.tokens)} tokens`;
    return `<div class="provider-row" style="--provider-color:${provider.color}">
      <div class="provider-row-top"><div class="provider-label">${providerGlyph(provider.id)}<strong>${escapeHtml(provider.name)}</strong></div><strong>${formatMetric(provider[state.metric])}</strong></div>
      <div class="provider-bar"><span style="width:${Math.max(share, 1.5)}%"></span></div>
      <div class="provider-meta">${detail}</div>
    </div>`;
  }).join('');
}

export function renderChart() {
  const { snapshot } = state;
  const { providers, daily } = snapshot;
  renderTotals(snapshot);

  let peak = 1;
  for (const point of daily) for (const { id } of providers) peak = Math.max(peak, dailyValue(point, id));
  const max = peak * 1.16;
  const x = index => daily.length > 1 ? index / (daily.length - 1) * WIDTH : 0;
  const y = value => BOTTOM - value / max * (BOTTOM - TOP);

  const series = providers.map(provider => ({ ...provider, points: daily.map((point, index) => ({ x: x(index), y: y(dailyValue(point, provider.id)) })) }));
  document.querySelector('#chart-series').innerHTML = daily.length ? series.map(({ id, color, points }) => {
    const line = smoothPath(points);
    return `<path class="chart-area-fill" d="${line} L ${WIDTH} ${BOTTOM} L 0 ${BOTTOM} Z" fill="url(#area-${id})"/><path class="chart-line" style="stroke:${color}" d="${line}"/>`;
  }).join('') : '';
  document.querySelector('#chart-dots').innerHTML = daily.length ? series.map(({ color, points }) => `<circle class="chart-dot" style="fill:${color}" cx="${points.at(-1).x}" cy="${points.at(-1).y}" r="3"/>`).join('') : '';
  document.querySelector('#chart-y-labels').innerHTML = [1, 0.66, 0.33, 0].map(ratio => `<span>${formatMetric(max * ratio, 0)}</span>`).join('');
  const labels = [daily[0], daily[Math.floor(daily.length / 2)], daily.at(-1)].filter(Boolean);
  document.querySelector('#chart-x-labels').innerHTML = labels.map(({ date }) => `<span>${formatDate(date)}</span>`).join('');
}

export function setupChartTooltip() {
  const area = document.querySelector('#chart-area');
  const chart = document.querySelector('#usage-chart');
  const tooltip = document.querySelector('#chart-tooltip');
  const line = document.querySelector('#chart-hover-line');
  let frame = null;
  let pointer = null;

  const draw = () => {
    frame = null;
    const { daily, providers } = state.snapshot;
    const bounds = chart.getBoundingClientRect();
    if (!daily.length || !bounds.width) return;
    const ratio = Math.min(1, Math.max(0, (pointer.x - bounds.left) / bounds.width));
    const point = daily[Math.round(ratio * (daily.length - 1))];
    line.setAttribute('x1', ratio * WIDTH);
    line.setAttribute('x2', ratio * WIDTH);
    line.setAttribute('opacity', '1');
    tooltip.innerHTML = `<div class="tooltip-date">${formatDate(point.date, { weekday: 'short' })}</div>${providers.map(({ id, color, shortName }) =>
      `<div class="tooltip-row"><span>${swatch(color)}${escapeHtml(shortName)}</span><b>${formatMetric(dailyValue(point, id))}</b></div>`).join('')}`;
    tooltip.hidden = false;
    const frameBounds = area.getBoundingClientRect();
    const left = pointer.x - frameBounds.left + 12;
    tooltip.style.left = `${Math.max(3, Math.min(frameBounds.width - tooltip.offsetWidth - 3, left))}px`;
    tooltip.style.top = `${Math.max(8, pointer.y - frameBounds.top - 40)}px`;
  };

  area.addEventListener('mousemove', event => {
    pointer = { x: event.clientX, y: event.clientY };
    frame ??= requestAnimationFrame(draw);
  });
  area.addEventListener('mouseleave', () => {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    tooltip.hidden = true;
    line.setAttribute('opacity', '0');
  });
}
