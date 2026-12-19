import http from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { configureProviders, getAllowances, registry } from './allowances.mjs';
import { getSnapshot } from './snapshot.mjs';

const appDir = fileURLToPath(new URL('../app', import.meta.url));
const contentTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
  '.woff2': 'font/woff2'
};
const MAX_BODY_BYTES = 16_384;
const JSON_TYPE = 'application/json; charset=utf-8';

function send(response, status, body, headers = {}) {
  response.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', ...headers });
  response.end(body);
}
const sendJson = (response, payload, status = 200) => send(response, status, JSON.stringify(payload), { 'Content-Type': JSON_TYPE, 'Cache-Control': 'no-store' });

// Provider settings choose which local executables run, so a website must not
// be able to change them through a cross-origin request or DNS rebinding.
function isSameOrigin({ headers }, url) {
  return ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    && headers['content-type'] === 'application/json'
    && (!headers.origin || headers.origin === `http://${headers.host}`)
    && headers['sec-fetch-site'] !== 'cross-site';
}

async function updateProviders(request, response) {
  try {
    let body = '';
    for await (const chunk of request) {
      body += chunk;
      if (body.length > MAX_BODY_BYTES) throw new Error('Provider settings are too large.');
    }
    const result = await registry.update(JSON.parse(body));
    await configureProviders();
    sendJson(response, result);
  } catch (error) {
    const message = error instanceof SyntaxError ? 'Invalid provider settings.'
      : error.code ? 'Could not save provider settings on this Mac.' : error.message;
    sendJson(response, { error: message }, 400);
  }
}

const api = {
  '/api/providers': query => configureProviders(query.has('scan')),
  '/api/allowances': query => getAllowances(query.has('force')),
  '/api/usage': query => getSnapshot(query.get('days'))
};

/** Maps a URL to a file in app/. Nothing else is ever served. */
function staticFile(pathname) {
  const filePath = path.join(appDir, decodeURIComponent(pathname).replace(/\/$/, '/index.html'));
  const type = contentTypes[path.extname(filePath)];
  return type && filePath.startsWith(appDir + path.sep) ? { filePath, type } : null;
}

// Assets are validated by stat and served from memory. Browsers revalidate and
// normally receive an empty 304.
const assets = new Map();
async function serveStatic(request, response, pathname) {
  const file = staticFile(pathname);
  const stats = file && await fs.stat(file.filePath).catch(() => null);
  if (!stats?.isFile()) return send(response, 404, 'Not found');

  const etag = `W/"${stats.size.toString(16)}-${Math.round(stats.mtimeMs).toString(16)}"`;
  const headers = { 'Content-Type': file.type, 'Cache-Control': 'no-cache', ETag: etag, 'Content-Security-Policy': "frame-ancestors 'none'" };
  if (request.headers['if-none-match'] === etag) return send(response, 304, undefined, headers);
  let asset = assets.get(file.filePath);
  if (asset?.etag !== etag) {
    asset = { etag, body: await fs.readFile(file.filePath) };
    assets.set(file.filePath, asset);
  }
  send(response, 200, asset.body, headers);
}

export const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
    if (request.method === 'POST' && url.pathname === '/api/providers') {
      if (!isSameOrigin(request, url)) return send(response, 403, 'Forbidden');
      return await updateProviders(request, response);
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') return send(response, 405, 'Method not allowed', { Allow: 'GET, HEAD' });
    const load = api[url.pathname];
    if (load) return sendJson(response, await load(url.searchParams));
    await serveStatic(request, response, url.pathname);
  } catch {
    send(response, 500, 'Server error');
  }
});

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 5173);
  server.listen(port, '127.0.0.1', () => console.log(`Usage Pulse running at http://127.0.0.1:${port}`));
}
