import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import {
  REMOTE_TUNNEL_STREAM_KIND,
  matchTunnelRoute,
} from '@nimiplatform/kit/shell/electron/main';
import {
  WEKNORA_MANIFEST_TUNNEL_ROUTES,
  WEKNORA_TUNNEL_ROUTES,
  createTunnelAuthForwarder,
} from '../../dist-electron/tunnel-bridge.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const manifest = parseYaml(readFileSync(path.join(repoRoot, 'nimi.app.yaml'), 'utf8'));

function rawHttpRequest(options) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: options.port,
        method: options.method ?? 'GET',
        path: options.path,
        headers: options.headers ?? {},
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

test('nimi.app.yaml remote_access.routes matches WEKNORA_MANIFEST_TUNNEL_ROUTES 1:1 with zero wildcards', () => {
  assert.deepEqual(manifest.app_access, ['runtime.consume', 'remote.tunnel']);
  assert.equal(manifest.remote_access?.mode, 'pc-app-tunnel');

  const manifestRoutes = manifest.remote_access?.routes;
  assert.ok(Array.isArray(manifestRoutes) && manifestRoutes.length > 0);
  assert.ok(manifestRoutes.length <= 128, `Route count ${manifestRoutes.length} must not exceed 128`);
  assert.deepEqual(manifestRoutes, WEKNORA_MANIFEST_TUNNEL_ROUTES);

  const forbiddenSegments = new Set([
    'admin',
    'system',
    'mcp',
    'mcp-servers',
    'internal',
    '_internal',
    'debug',
    'v1',
    'upload-link',
    '__nimi',
    'runtime-access',
    'tenants',
    'organizations',
    'shares',
    'shared-knowledge-bases',
    'auto-setup',
    'register',
    'switch-tenant',
    'agent-chat',
  ]);

  const seenPaths = new Set();
  for (const entry of WEKNORA_MANIFEST_TUNNEL_ROUTES) {
    assert.equal(entry.kind, 'http');
    assert.ok(entry.path.startsWith('/api/knowledge/'), `Unexpected tunnel path prefix: ${entry.path}`);
    assert.ok(!entry.path.includes('*'), `Wildcard forbidden in tunnel path: ${entry.path}`);
    assert.ok(!seenPaths.has(entry.path), `Duplicate tunnel route: ${entry.path}`);
    seenPaths.add(entry.path);

    const segments = entry.path.split('/').slice(1);
    for (const seg of segments) {
      assert.ok(!forbiddenSegments.has(seg.toLowerCase()), `Forbidden segment "${seg}" in ${entry.path}`);
    }

    const concretePath = entry.path.replace(/:([A-Za-z_][A-Za-z0-9_-]*)/gu, 'sample-$1');
    for (const method of entry.methods) {
      assert.equal(
        matchTunnelRoute(WEKNORA_TUNNEL_ROUTES, REMOTE_TUNNEL_STREAM_KIND.HTTP, method, concretePath),
        true,
        `Kit matchTunnelRoute rejected declared route ${method} ${entry.path}`,
      );
    }
  }
});

test('tunnel forwarder denies forbidden routes, browser headers, spoofed hosts, and websocket upgrades', async (t) => {
  const upstreamHits = [];
  const upstream = http.createServer((req, res) => {
    upstreamHits.push(`${req.method} ${req.url}`);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => upstream.close(() => resolve())));

  const upstreamPort = upstream.address().port;
  const forwarder = await createTunnelAuthForwarder({
    targetOrigin: `http://127.0.0.1:${upstreamPort}`,
    token: 'a'.repeat(64),
  });
  t.after(() => forwarder.close());

  const forwarderUrl = new URL(forwarder.baseUrl);
  const forwarderPort = Number(forwarderUrl.port);
  const validHost = forwarderUrl.host;

  const deniedCases = [
    { method: 'GET', path: '/api/v1/knowledge-bases' },
    { method: 'GET', path: '/api/knowledge/system/info' },
    { method: 'GET', path: '/api/knowledge/system/capabilities' },
    { method: 'GET', path: '/api/knowledge/system/admin/users' },
    { method: 'POST', path: '/api/knowledge/auth/auto-setup' },
    { method: 'POST', path: '/api/knowledge/auth/register' },
    { method: 'POST', path: '/api/knowledge/auth/switch-tenant' },
    { method: 'GET', path: '/api/knowledge/tenants/1' },
    { method: 'GET', path: '/api/knowledge/organizations' },
    { method: 'GET', path: '/api/knowledge/knowledge-bases/kb-1/shares' },
    { method: 'GET', path: '/api/knowledge/mcp-services' },
    { method: 'POST', path: '/api/knowledge/models/nimi-1/debug' },
    { method: 'POST', path: '/api/knowledge/local-browser/internal' },
    { method: 'POST', path: '/api/knowledge/agent-chat/sess-1' },
    { method: 'DELETE', path: '/api/knowledge/models' },
    { method: 'GET', path: '/api/knowledge/../api/v1/system/info' },
  ];

  for (const denied of deniedCases) {
    const res = await rawHttpRequest({
      port: forwarderPort,
      method: denied.method,
      path: denied.path,
      headers: { host: validHost },
    });
    assert.equal(res.status, 403, `Expected 403 for ${denied.method} ${denied.path}`);
  }

  const forbiddenHeaderCases = [
    { origin: 'https://evil.example' },
    { referer: 'https://evil.example/page' },
    { cookie: 'session=abc' },
    { authorization: 'Bearer leaked-browser-token' },
    { 'sec-fetch-site': 'cross-site' },
  ];

  for (const extraHeaders of forbiddenHeaderCases) {
    const res = await rawHttpRequest({
      port: forwarderPort,
      method: 'GET',
      path: '/api/knowledge/knowledge-bases',
      headers: { host: validHost, ...extraHeaders },
    });
    assert.equal(res.status, 403, `Expected 403 for forbidden headers ${JSON.stringify(extraHeaders)}`);
  }

  const badHostRes = await rawHttpRequest({
    port: forwarderPort,
    method: 'GET',
    path: '/api/knowledge/knowledge-bases',
    headers: { host: 'evil.localhost:1234' },
  });
  assert.equal(badHostRes.status, 403);

  const upgradeReply = await new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port: forwarderPort }, () => {
      socket.write(
        `GET /api/knowledge/sessions/sess-1 HTTP/1.1\r\n`
          + `Host: ${validHost}\r\n`
          + `Connection: Upgrade\r\n`
          + `Upgrade: websocket\r\n`
          + `Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n`
          + `Sec-WebSocket-Version: 13\r\n\r\n`,
      );
    });
    const chunks = [];
    socket.on('data', (chunk) => chunks.push(chunk));
    socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    socket.on('error', reject);
  });
  assert.match(upgradeReply, /^HTTP\/1\.1 403 Forbidden/u);

  assert.deepEqual(upstreamHits, [], 'Denied requests must never reach the loopback Go backend');
});

test('tunnel forwarder rewrites /api/knowledge/ to /api/v1/, injects private proof, maps X-WeKnora-Auth, and streams SSE without buffering', async (t) => {
  const proof = 'b'.repeat(64);
  const received = [];
  let releaseSecondSseChunk;
  const secondChunkGate = new Promise((resolve) => {
    releaseSecondSseChunk = resolve;
  });
  let upstreamAborted = false;

  const upstream = http.createServer((req, res) => {
    if (req.url?.startsWith('/api/v1/knowledge-bases')) {
      received.push({
        method: req.method,
        url: req.url,
        headers: { ...req.headers },
      });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ success: true, data: [] }));
      return;
    }

    if (req.url === '/api/v1/knowledge-chat/sess-42' && req.method === 'POST') {
      const bodyChunks = [];
      req.on('data', (c) => bodyChunks.push(c));
      req.on('end', () => {
        received.push({
          method: req.method,
          url: req.url,
          headers: { ...req.headers },
          body: Buffer.concat(bodyChunks).toString('utf8'),
        });
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache',
        });
        res.write('data: {"response_type":"answer","content":"first-chunk"}\n\n');
        void secondChunkGate.then(() => {
          if (!res.destroyed) {
            res.write('data: {"response_type":"complete","content":"second-chunk"}\n\n');
            res.end();
          }
        });
      });
      return;
    }

    if (req.url?.startsWith('/api/v1/sessions/continue-stream/sess-abort')) {
      req.on('close', () => {
        upstreamAborted = true;
      });
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
      res.write('data: {"response_type":"heartbeat"}\n\n');
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => upstream.close(() => resolve())));

  const upstreamPort = upstream.address().port;
  const forwarder = await createTunnelAuthForwarder({
    targetOrigin: `http://127.0.0.1:${upstreamPort}`,
    token: proof,
  });
  t.after(() => forwarder.close());

  const forwarderUrl = new URL(forwarder.baseUrl);
  const forwarderPort = Number(forwarderUrl.port);
  const validHost = forwarderUrl.host;

  // 1. Standard JSON route with rewrite, proof override, dangerous header stripping, and Bearer mapping
  const kbRes = await rawHttpRequest({
    port: forwarderPort,
    method: 'GET',
    path: '/api/knowledge/knowledge-bases?creator=mine',
    headers: {
      host: validHost,
      'x-weknora-process': 'spoofed-proof',
      'x-weknora-desktop-token': 'spoofed-desktop-token',
      'x-api-key': 'spoofed-api-key',
      'x-weknora-auth': 'Bearer wk-user-jwt-123',
      'x-tenant-id': '7',
      'accept-language': 'en-US',
    },
  });
  assert.equal(kbRes.status, 200);
  assert.equal(received[0].url, '/api/v1/knowledge-bases?creator=mine');
  assert.equal(received[0].headers['x-weknora-process'], proof);
  assert.equal(received[0].headers['x-weknora-desktop-token'], undefined);
  assert.equal(received[0].headers['x-api-key'], undefined);
  assert.equal(received[0].headers['x-weknora-auth'], undefined);
  assert.equal(received[0].headers.authorization, 'Bearer wk-user-jwt-123');
  assert.equal(received[0].headers['x-tenant-id'], '7');
  assert.equal(received[0].headers['accept-language'], 'en-US');

  // Non-Bearer x-weknora-auth must NOT become upstream Authorization
  const nonBearerRes = await rawHttpRequest({
    port: forwarderPort,
    method: 'GET',
    path: '/api/knowledge/knowledge-bases',
    headers: {
      host: validHost,
      'x-weknora-auth': 'Basic dXNlcjpwYXNz',
    },
  });
  assert.equal(nonBearerRes.status, 200);
  assert.equal(received[1].headers.authorization, undefined);

  // 2. Live incremental SSE streaming (chunk 1 arrives BEFORE upstream sends chunk 2)
  const sseChunks = [];
  await new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: forwarderPort,
        method: 'POST',
        path: '/api/knowledge/knowledge-chat/sess-42',
        headers: {
          host: validHost,
          'content-type': 'application/json',
          'x-weknora-auth': 'Bearer wk-stream-jwt',
        },
      },
      (res) => {
        assert.equal(res.statusCode, 200);
        assert.match(String(res.headers['content-type']), /^text\/event-stream/u);
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          sseChunks.push(chunk);
          if (sseChunks.join('').includes('first-chunk')) {
            releaseSecondSseChunk();
          }
        });
        res.on('end', resolve);
      },
    );
    req.on('error', reject);
    req.end(JSON.stringify({ query: 'hello' }));
  });
  assert.equal(received[2].url, '/api/v1/knowledge-chat/sess-42');
  assert.equal(received[2].headers['x-weknora-process'], proof);
  assert.equal(received[2].headers.authorization, 'Bearer wk-stream-jwt');
  assert.equal(received[2].body, JSON.stringify({ query: 'hello' }));
  assert.match(sseChunks.join(''), /first-chunk[\s\S]*second-chunk/u);

  // 3. Client abort tears down upstream SSE request cleanly
  await new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: forwarderPort,
        method: 'GET',
        path: '/api/knowledge/sessions/continue-stream/sess-abort?message_id=m1',
        headers: { host: validHost },
      },
      (res) => {
        res.once('data', () => {
          req.destroy();
          resolve();
        });
      },
    );
    req.on('error', (err) => {
      if (err.code === 'ECONNRESET') resolve();
      else reject(err);
    });
    req.end();
  });

  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(upstreamAborted, true, 'Aborting SSE client should tear down upstream request');
});
