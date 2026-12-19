// OpenCode exposes usage only as printed totals from `opencode stats`.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { providersOf } from './allowances.mjs';
import { memoizeAsync } from './caches.mjs';
import { ttlMs } from './config.mjs';
import { runCommand } from './util.mjs';

function parseCompact(value) {
  const [, number, unit = ''] = /([\d.]+)\s*([KMBT]?)/i.exec(String(value || '').replaceAll(',', '')) || [];
  return (Number(number) || 0) * ({ k: 1e3, m: 1e6, b: 1e9, t: 1e12 }[unit.toLowerCase()] || 1);
}

function parseOpenCodeStats(text) {
  const field = name => new RegExp(`\\n${name}\\s+([\\d.,]+\\s*[KMBT]?)`, 'i').exec(text)?.[1];
  const uncachedInput = parseCompact(field('Input'));
  const output = parseCompact(field('Output'));
  const cachedInput = parseCompact(field('Cache Read'));
  const sessions = field('Sessions') === undefined ? null : parseCompact(field('Sessions'));
  const tokens = uncachedInput + output + cachedInput;
  return tokens > 0 || sessions !== null ? { tokens, sessions, uncachedInput, cachedInput, output } : null;
}

export const openCodeStats = memoizeAsync(ttlMs.opencode, async days => {
  const [config] = providersOf('opencode');
  if (!config) return null;
  const configFile = path.join(config.home, 'opencode.json');
  const env = { ...process.env, OPENCODE_CONFIG: await fs.stat(configFile).then(() => configFile, () => `${configFile}c`) };
  return parseOpenCodeStats(await runCommand(config.command, ['stats', '--days', days], env));
});
