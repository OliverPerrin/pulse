import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { homeDir } from './config.mjs';

export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/** A non-negative number; anything unusable counts as zero. */
export const count = value => Math.max(0, Number(value) || 0);

/** A percentage, or null when the value was not actually reported. */
export function finitePercent(value) {
  if (value === null || value === undefined || typeof value === 'boolean' || String(value).trim() === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? clamp(number, 0, 100) : null;
}

export function readJson(filePath) {
  return fs.readFile(filePath, 'utf8').then(JSON.parse).catch(() => null);
}

export async function writeJsonAtomically(filePath, value) {
  const temporary = `${filePath}.${process.pid}.tmp`;
  await fs.mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
  await fs.writeFile(temporary, JSON.stringify(value, null, 2), { mode: 0o600 });
  await fs.rename(temporary, filePath);
}

/** Resolves to stdout, or an empty string when the command fails. */
export function runCommand(command, args, env = process.env) {
  return new Promise(resolve => {
    execFile(command, args, { timeout: 5500, env, cwd: homeDir, maxBuffer: 1024 * 1024 }, (error, stdout = '') => {
      resolve(error ? '' : stdout);
    });
  });
}
