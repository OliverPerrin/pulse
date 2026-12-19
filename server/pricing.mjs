// Used until the local LiteLLM table lists a newly released model.
const builtInModelRates = [
  ['gpt-6-astra', { input: 0.00001, output: 0.00005, cacheRead: 0.000001, cacheCreation: 0.0000125 }]
];

// Aliases without a version cannot be priced.
const unpriceableModels = new Set(['<synthetic>', 'synthetic', 'opus', 'sonnet', 'haiku', 'fable']);

function normalizeModelName(model) {
  return String(model || '').trim().toLowerCase().split('/').at(-1);
}

/** Converts a LiteLLM price document into per-token rates keyed by model. */
export function parseRateTable(document) {
  const table = new Map(builtInModelRates);
  for (const [name, raw] of Object.entries(document || {})) {
    const input = Number(raw?.input_cost_per_token);
    const output = Number(raw?.output_cost_per_token);
    if (!Number.isFinite(input) || !Number.isFinite(output)) continue;
    const orInput = value => Number.isFinite(Number(value)) ? Number(value) : input;
    table.set(normalizeModelName(name), {
      input,
      output,
      cacheRead: orInput(raw.cache_read_input_token_cost),
      cacheCreation: orInput(raw.cache_creation_input_token_cost)
    });
  }
  return table;
}

function modelRate(rates, model) {
  const name = normalizeModelName(model);
  if (!name || unpriceableModels.has(name)) return null;
  return rates.get(name) ?? rates.get(name.replace(/-\d{4}-\d{2}-\d{2}$/, '')) ?? null;
}

/**
 * Estimated API cost. A positive provider-reported cost wins; a reported zero
 * is usually a missing price for a new model, so it is priced again here.
 */
export function priceTokens(rates, model, usage, reportedCost = null) {
  const reported = Number(reportedCost);
  if (Number.isFinite(reported) && reported > 0) return reported;
  const rate = modelRate(rates, model);
  if (!rate) return 0;
  return usage.uncachedInput * rate.input + usage.cachedInput * rate.cacheRead
    + usage.cacheCreation * rate.cacheCreation + usage.output * rate.output;
}

/** API cost avoided because input was read from cache. */
export function cacheSavings(rates, model, usage) {
  const rate = modelRate(rates, model);
  return rate ? usage.cachedInput * (rate.input - rate.cacheRead) : 0;
}
