import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import test from 'node:test';
import { server } from '../server/index.mjs';

test('static serving exposes app assets but not repository files', async t => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const path of ['/', '/main.js', '/styles.css', '/icon.png', '/fonts/fonts.css', '/fonts/manrope.woff2']) {
    const response = await fetch(base + path);
    assert.equal(response.status, 200, path);
    await response.arrayBuffer();
  }
  for (const path of ['/fonts/OFL.txt', '/.git/config', '/.env', '/package.json', '/server/index.mjs', '/README.md', '/%2e%2e%2fserver/index.mjs', '/fonts/%2e%2e%2f%2e%2e%2fpackage.json', '/marketing/index.html', '/node_modules/electron/package.json', '/fonts/../../.git/config']) {
    const response = await fetch(base + path);
    assert.equal(response.status, 404, path);
    assert.equal(await response.text(), 'Not found');
  }
  for (const headers of [
    { 'Content-Type': 'application/json', Origin: 'https://untrusted.example' },
    { 'Content-Type': 'text/plain' },
    { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'cross-site' }
  ]) {
    const response = await fetch(base + '/api/providers', { method: 'POST', headers, body: '{"type":"complete"}' });
    assert.equal(response.status, 403, JSON.stringify(headers));
    await response.text();
  }
  const hostStatus = await new Promise((resolve, reject) => {
    const req = request(base + '/api/providers', { method: 'POST', headers: { Host: 'untrusted.example', 'Content-Type': 'application/json' } }, response => {
      response.resume(); response.on('end', () => resolve(response.statusCode));
    });
    req.on('error', reject); req.end('{"type":"complete"}');
  });
  assert.equal(hostStatus, 403);
});
