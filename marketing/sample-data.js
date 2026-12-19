// Runs before the dashboard in the website demo and answers its API requests
// with invented accounts and usage. Nothing here comes from a real profile.
(() => {
  const DAY = 86_400_000;
  const inHours = hours => Math.floor(Date.now() / 1000 + hours * 3600);

  const profiles = [
    ['personal', 'claude', 'Personal', '~/.claude'],
    ['team', 'claude', 'Team', '~/.claude-team'],
    ['codex', 'codex', 'Personal', '~/.codex'],
    ['codex-work', 'codex', 'Work', '~/.codex-work']
  ].map(([id, provider, name, home]) => ({ id, provider, name, home, source: 'Local configuration', enabled: true, configExists: true }));

  const window5h = (remaining, hours) => ({ tag: '5H', label: '5 hour window', remaining, remainingPercent: remaining, resetsAt: inHours(hours) });
  const window7d = (remaining, hours) => ({ tag: '7D', label: 'Weekly window', remaining, remainingPercent: remaining, resetsAt: inHours(hours) });
  const claude = (id, profile, plan, limits) => ({ id, profile, plan, limits, connected: true, planSource: 'providerReported', fetchedAt: Date.now(), note: 'Provider-reported usage' });
  const codex = (id, profile, plan, windows, extra) => ({
    id, profile, plan, windows, connected: true, exact: true, planSource: 'providerReported',
    rateFetchedAt: Date.now(), usageExact: true, usageFetchedAt: Date.now(), ...extra
  });

  function allowances() {
    const enabled = new Set(profiles.filter(profile => profile.enabled).map(({ id }) => id));
    const isEnabled = ({ id }) => enabled.has(id);
    return {
      fetchedAt: Date.now(),
      claudeAccounts: [
        claude('personal', 'Personal', 'Pro', [window5h(74, 3.4), window7d(61, 92)]),
        claude('team', 'Team', 'Max', [window5h(88, 4.2), window7d(46, 51)])
      ].filter(isEnabled),
      codexAccounts: [
        codex('codex', 'Personal', 'plus', [window5h(38, 1.7), window7d(69, 70)], { bankedResets: 2, rangeTokens: 412e6 }),
        codex('codex-work', 'Work', 'pro', [window5h(12, 0.8), window7d(57, 118)], { bankedResets: 0, rangeTokens: 655e6 })
      ].filter(isEnabled)
    };
  }

  // Each provider has a typical daily cost and a token count per dollar.
  const providers = [
    { id: 'codex', name: 'Codex', shortName: 'Codex', color: '#e5e7eb', daily: 14, tokensPerDollar: 1.5e6, sessions: 3, source: 'Local transcripts' },
    { id: 'claude', name: 'Claude Code', shortName: 'Claude', color: '#ff825f', daily: 19, tokensPerDollar: 1.3e6, sessions: 4, source: 'Local transcripts' },
    { id: 'commandcode', name: 'Command Code', shortName: 'Command', color: '#b99cff', daily: 4, tokensPerDollar: 1.1e6, sessions: 1, source: 'Local transcripts' },
    { id: 'opencode', name: 'OpenCode', shortName: 'OpenCode', color: '#64dcc4', daily: 2.2, tokensPerDollar: 2e6, sessions: 1, source: 'opencode stats' }
  ];
  const models = [
    ['claude-opus-5-5', 'claude', 0.72], ['claude-sonnet-5-5', 'claude', 0.28],
    ['gpt-6-astra', 'codex', 0.83], ['gpt-5-codex', 'codex', 0.17],
    ['claude-sonnet-5-5', 'commandcode', 1], ['gpt-6-astra', 'opencode', 1]
  ];

  /** A fixed value from 0 to 1, so every visit and range shows the same days. */
  const noise = seed => { const value = Math.sin(seed * 12.9898) * 43758.5453; return value - Math.floor(value); };

  function usage(range) {
    const days = range === 'lifetime' ? 160 : Number(range);
    const today = Math.floor(Date.now() / DAY);
    const daily = Array.from({ length: days }, (_, index) => {
      const day = today - days + 1 + index;
      const weekend = [2, 3].includes(day % 7);
      const point = { date: new Date(day * DAY).toISOString().slice(0, 10) };
      providers.forEach(({ id, daily: typical, tokensPerDollar }, position) => {
        const level = noise(day * 7 + position);
        const cost = weekend && level < 0.6 ? 0 : typical * (weekend ? 0.3 : 0.45 + level * 1.1);
        point[id] = Math.round(cost * 100) / 100;
        point[`${id}Tokens`] = Math.round(cost * tokensPerDollar);
      });
      return point;
    });
    const total = key => daily.reduce((sum, point) => sum + point[key], 0);
    const totals = providers.map(provider => ({
      ...provider, status: 'detected', cost: total(provider.id), tokens: total(`${provider.id}Tokens`), sessions: provider.sessions * days
    }));
    const sum = key => totals.reduce((result, provider) => result + provider[key], 0);
    const totalTokens = sum('tokens');
    return {
      ...allowances(), allowanceFetchedAt: Date.now(), rangeDays: days, rangeKey: String(range), providers: totals, daily,
      models: models.map(([name, provider, share]) => {
        const { cost, tokens } = totals.find(({ id }) => id === provider);
        return { name, provider, cost: cost * share, tokens: tokens * share };
      }).sort((a, b) => b.cost - a.cost),
      summary: {
        totalCost: sum('cost'), totalTokens, sessions: sum('sessions'), cacheSavings: sum('cost') * 3.6,
        cachedInput: totalTokens * 0.86, uncachedInput: totalTokens * 0.07, cacheCreationInput: totalTokens * 0.04, output: totalTokens * 0.03
      }
    };
  }

  function updateProfiles({ type, id, enabled }) {
    if (type === 'add') return { error: 'Custom providers are available in the app.' };
    if (type === 'toggle') profiles.find(profile => profile.id === id).enabled = enabled;
    return { setupComplete: true, providers: profiles };
  }

  window.fetch = async (url, { body } = {}) => {
    const { pathname, searchParams } = new URL(url, location.origin);
    const payload = pathname === '/api/usage' ? usage(searchParams.get('days'))
      : pathname === '/api/allowances' ? allowances()
        : updateProfiles(body ? JSON.parse(body) : {});
    return new Response(JSON.stringify(payload), { status: payload.error ? 400 : 200 });
  };

  // The native method would also scroll the page around the demo.
  Element.prototype.scrollIntoView = function ({ behavior } = {}) {
    const margin = parseFloat(getComputedStyle(this).scrollMarginTop);
    scrollTo({ top: this.getBoundingClientRect().top + scrollY - margin, behavior });
  };
})();
