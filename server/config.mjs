import { homedir } from 'node:os';
import path from 'node:path';

export const DAY_MS = 86_400_000;
export const LIFETIME_DAYS = 3650;

export const homeDir = homedir();
export const t3DataDir = path.join(homeDir, '.t3', 'userdata');
export const modelRatesPath = path.join(t3DataDir, 'usage-model-rates.json');
export const codexCachePath = path.join(t3DataDir, 'usage-pulse-account-cache.json');
export const claudeCachePath = path.join(t3DataDir, 'usage-pulse-claude-usage-cache.json');

// The main window and the menu-bar popover poll this server independently.
export const ttlMs = {
  history: Number(process.env.PULSE_SNAPSHOT_TTL_MS ?? 15_000),
  codex: Number(process.env.PULSE_CODEX_TTL_MS ?? 10_000),
  opencode: Number(process.env.PULSE_OPENCODE_TTL_MS ?? 60_000),
  claudeSubscription: 60_000,
  allowances: 5000
};

// `costPerToken` is a blended reference rate, used only for tokens whose model
// or price was not reported.
export const providerCatalog = [
  { id: 'codex', name: 'Codex', shortName: 'Codex', color: '#e5e7eb', costPerToken: 1928.4 / 8.33e9 },
  { id: 'claude', name: 'Claude Code', shortName: 'Claude', color: '#ff825f' },
  { id: 'commandcode', name: 'Command Code', shortName: 'Command', color: '#b99cff', costPerToken: 14.9 / 84.3e6 },
  { id: 'cursor', name: 'Cursor', shortName: 'Cursor', color: '#79a7ff' },
  { id: 'opencode', name: 'OpenCode', shortName: 'OpenCode', color: '#64dcc4', costPerToken: 4.78 / 46.2e6 }
];
