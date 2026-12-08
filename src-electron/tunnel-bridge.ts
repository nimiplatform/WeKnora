import http, { type IncomingHttpHeaders, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Duplex } from 'node:stream';
import {
  REMOTE_TUNNEL_STREAM_KIND,
  matchTunnelRoute,
  type RemoteTunnelRouteRule,
} from '@nimiplatform/kit/shell/electron/main';

export type ManifestTunnelRouteEntry = Readonly<{
  path: string;
  methods: readonly string[];
  kind: 'http';
}>;

/**
 * Canonical pc-app-tunnel route allowlist for WeKnora.
 * Must stay 1:1 with `remote_access.routes` in `nimi.app.yaml`.
 * Incoming `/api/knowledge/...` paths are rewritten to the loopback Go
 * backend's `/api/v1/...` prefix after allowlist verification.
 */
export const WEKNORA_MANIFEST_TUNNEL_ROUTES: readonly ManifestTunnelRouteEntry[] = Object.freeze([
  { path: '/api/knowledge/auth/config', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/auth/login', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/auth/logout', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/auth/me', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/auth/me/preferences', methods: ['PUT'], kind: 'http' },
  { path: '/api/knowledge/auth/oidc/config', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/auth/refresh', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/auth/validate', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/agents', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/models', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/notifications', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/storage-backends', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/vector-stores', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/image-attrs/schema', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/image-pipelines', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/user/favorites', methods: ['GET', 'POST'], kind: 'http' },
  { path: '/api/knowledge/user/favorites/:type/:id', methods: ['DELETE'], kind: 'http' },
  { path: '/api/knowledge/knowledge-bases', methods: ['GET', 'POST'], kind: 'http' },
  { path: '/api/knowledge/knowledge-bases/:id', methods: ['GET', 'PUT', 'PATCH', 'DELETE'], kind: 'http' },
  { path: '/api/knowledge/knowledge-bases/:id/activity', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/knowledge-bases/:id/duplicate', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/knowledge-bases/:id/files', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/knowledge-bases/:id/gallery-config', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/knowledge-bases/:id/graph-search', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/knowledge-bases/:id/hybrid-search', methods: ['GET', 'POST'], kind: 'http' },
  { path: '/api/knowledge/knowledge-bases/:id/images', methods: ['GET', 'POST'], kind: 'http' },
  { path: '/api/knowledge/knowledge-bases/:id/move-targets', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/knowledge-bases/:id/pin', methods: ['PUT'], kind: 'http' },
  { path: '/api/knowledge/knowledge-bases/:id/profile/generate', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/knowledge-bases/:id/rebuild-index', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/knowledge-bases/:id/knowledge', methods: ['GET', 'DELETE'], kind: 'http' },
  { path: '/api/knowledge/knowledge-bases/:id/knowledge/batch-download', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/knowledge-bases/:id/knowledge/file', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/knowledge-bases/:id/knowledge/folders', methods: ['GET', 'PUT'], kind: 'http' },
  { path: '/api/knowledge/knowledge-bases/:id/knowledge/manual', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/knowledge-bases/:id/knowledge/url', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/knowledge-bases/:id/tags', methods: ['GET', 'POST'], kind: 'http' },
  { path: '/api/knowledge/knowledge-bases/:id/tags/:tag_id', methods: ['PUT', 'DELETE'], kind: 'http' },
  { path: '/api/knowledge/knowledge-bases/:id/faq/entries', methods: ['GET', 'POST', 'PATCH', 'DELETE'], kind: 'http' },
  { path: '/api/knowledge/knowledge-bases/:id/faq/entries/export', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/knowledge-bases/:id/faq/entries/fields', methods: ['PUT'], kind: 'http' },
  { path: '/api/knowledge/knowledge-bases/:id/faq/entries/tags', methods: ['PUT'], kind: 'http' },
  { path: '/api/knowledge/knowledge-bases/:id/faq/entries/:entry_id', methods: ['GET', 'PUT'], kind: 'http' },
  { path: '/api/knowledge/knowledge-bases/:id/faq/entries/:entry_id/similar-questions', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/knowledge-bases/:id/faq/entry', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/knowledge-bases/:id/faq/import/last-result/display', methods: ['PUT'], kind: 'http' },
  { path: '/api/knowledge/knowledge-bases/:id/faq/search', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/faq/import/progress/:task_id', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/knowledge-search', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/knowledge/batch', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/knowledge/batch-delete', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/knowledge/batch-reparse', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/knowledge/folder', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/knowledge/move', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/knowledge/move/progress/:task_id', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/knowledge/search', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/knowledge/tags', methods: ['PUT'], kind: 'http' },
  { path: '/api/knowledge/knowledge/manual/:id', methods: ['PUT'], kind: 'http' },
  { path: '/api/knowledge/knowledge/image/:id/:chunk_id', methods: ['PUT'], kind: 'http' },
  { path: '/api/knowledge/knowledge/:id', methods: ['GET', 'PUT', 'DELETE'], kind: 'http' },
  { path: '/api/knowledge/knowledge/:id/cancel-parse', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/knowledge/:id/download', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/knowledge/:id/preview', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/knowledge/:id/reparse', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/knowledge/:id/spans', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/chunks/by-id/:id', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/chunks/by-id/:id/questions', methods: ['PUT', 'DELETE'], kind: 'http' },
  { path: '/api/knowledge/chunks/by-id/:id/questions/regenerate', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/chunks/:knowledge_id', methods: ['GET', 'DELETE'], kind: 'http' },
  { path: '/api/knowledge/chunks/:knowledge_id/:id', methods: ['PUT', 'DELETE'], kind: 'http' },
  { path: '/api/knowledge/chunks/:knowledge_id/:id/revert', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/chunks/:knowledge_id/:id/revisions', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/knowledgebase/:kb_id/wiki/auto-fix', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/knowledgebase/:kb_id/wiki/folders', methods: ['GET', 'POST'], kind: 'http' },
  { path: '/api/knowledge/knowledgebase/:kb_id/wiki/folders/:folder_id', methods: ['PUT', 'DELETE'], kind: 'http' },
  { path: '/api/knowledge/knowledgebase/:kb_id/wiki/graph', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/knowledgebase/:kb_id/wiki/index', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/knowledgebase/:kb_id/wiki/issues', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/knowledgebase/:kb_id/wiki/issues/:issue_id/status', methods: ['PUT'], kind: 'http' },
  { path: '/api/knowledge/knowledgebase/:kb_id/wiki/lint', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/knowledgebase/:kb_id/wiki/move-page', methods: ['PUT'], kind: 'http' },
  { path: '/api/knowledge/knowledgebase/:kb_id/wiki/pages', methods: ['GET', 'POST'], kind: 'http' },
  { path: '/api/knowledge/knowledgebase/:kb_id/wiki/pages/:slug', methods: ['GET', 'PUT', 'DELETE'], kind: 'http' },
  { path: '/api/knowledge/knowledgebase/:kb_id/wiki/rebuild-links', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/knowledgebase/:kb_id/wiki/revert', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/knowledgebase/:kb_id/wiki/revisions/:slug', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/knowledgebase/:kb_id/wiki/search', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/knowledgebase/:kb_id/wiki/stats', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/knowledge-chat/:session_id', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/sessions', methods: ['GET', 'POST'], kind: 'http' },
  { path: '/api/knowledge/sessions/batch', methods: ['DELETE'], kind: 'http' },
  { path: '/api/knowledge/sessions/transcriptions', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/sessions/continue-stream/:session_id', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/sessions/:session_id', methods: ['GET', 'PUT', 'DELETE'], kind: 'http' },
  { path: '/api/knowledge/sessions/:session_id/messages', methods: ['DELETE'], kind: 'http' },
  { path: '/api/knowledge/sessions/:session_id/pin', methods: ['POST', 'DELETE'], kind: 'http' },
  { path: '/api/knowledge/sessions/:session_id/artifacts', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/sessions/:session_id/generate_title', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/sessions/:session_id/rewind', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/sessions/:session_id/stop', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/sessions/:session_id/suggestion-events', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/sessions/:session_id/messages/:message_id/artifacts', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/sessions/:session_id/messages/:message_id/artifacts/:index', methods: ['DELETE'], kind: 'http' },
  { path: '/api/knowledge/sessions/:session_id/messages/:message_id/artifacts/:index/download', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/sessions/:session_id/messages/:message_id/files', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/sessions/:session_id/messages/:message_id/suggestions', methods: ['GET', 'POST'], kind: 'http' },
  { path: '/api/knowledge/messages/chat-history-index/clear', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/messages/chat-history-stats', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/messages/search', methods: ['POST'], kind: 'http' },
  { path: '/api/knowledge/messages/:session_id/load', methods: ['GET'], kind: 'http' },
  { path: '/api/knowledge/messages/:session_id/:id', methods: ['DELETE'], kind: 'http' },
]);

export const WEKNORA_TUNNEL_ROUTES: readonly RemoteTunnelRouteRule[] = Object.freeze(
  WEKNORA_MANIFEST_TUNNEL_ROUTES.map((entry) => Object.freeze({
    path: entry.path,
    methods: Object.freeze([...entry.methods]),
    websocket: false,
  })),
);

export type TunnelAuthForwarder = Readonly<{
  baseUrl: string;
  close: () => Promise<void>;
}>;

const TUNNEL_PREFIX = '/api/knowledge/';
const WORKER_PREFIX = '/api/v1/';
const WEKNORA_AUTH_HEADER = 'x-weknora-auth';
const REJECTED_BROWSER_HEADERS = new Set(['origin', 'referer', 'cookie', 'authorization']);
const STRIPPED_INCOMING_HEADERS = new Set([
  'x-weknora-process',
  'x-weknora-desktop-token',
  WEKNORA_AUTH_HEADER,
  'x-api-key',
  'x-external-user-id',
  'x-external-user-token',
  'x-embed-session',
  'host',
  'connection',
  'upgrade',
  'keep-alive',
]);

function isLoopbackAddress(remoteAddress: string | undefined): boolean {
  return remoteAddress === '127.0.0.1' || remoteAddress === '::ffff:127.0.0.1';
}

function hasForbiddenBrowserHeader(headers: IncomingHttpHeaders): boolean {
  for (const key of Object.keys(headers)) {
    const lower = key.toLowerCase();
    if (REJECTED_BROWSER_HEADERS.has(lower) || lower.startsWith('sec-fetch-')) {
      return true;
    }
  }
  return false;
}

function extractWeKnoraBearerAuth(incoming: IncomingHttpHeaders): string | undefined {
  const raw = incoming[WEKNORA_AUTH_HEADER];
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!/^Bearer\s+\S+$/u.test(trimmed)) return undefined;
  return trimmed;
}

function buildForwardedHeaders(
  incoming: IncomingHttpHeaders,
  targetHost: string,
  token: string,
): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [rawKey, value] of Object.entries(incoming)) {
    if (value === undefined) continue;
    const key = rawKey.toLowerCase();
    if (
      STRIPPED_INCOMING_HEADERS.has(key)
      || REJECTED_BROWSER_HEADERS.has(key)
      || key.startsWith('sec-fetch-')
    ) {
      continue;
    }
    out[key] = value;
  }
  const businessAuth = extractWeKnoraBearerAuth(incoming);
  if (businessAuth) {
    out.authorization = businessAuth;
  }
  out.host = targetHost;
  out['x-weknora-process'] = token;
  return out;
}

/**
 * Localhost-only reverse proxy used exclusively as the `baseUrl` target of Kit's
 * `startLocalAppTunnel()`. It enforces the exact `/api/knowledge/...` route
 * allowlist, rejects browser CSRF/Authorization headers, rewrites
 * `/api/knowledge/` -> `/api/v1/`, injects the private per-session
 * `X-WeKnora-Process` proof for the loopback Go backend, and streams HTTP and
 * SSE (`text/event-stream`) responses without buffering.
 */
export async function createTunnelAuthForwarder(options: {
  readonly targetOrigin: string;
  readonly token: string;
  readonly routes?: readonly RemoteTunnelRouteRule[];
}): Promise<TunnelAuthForwarder> {
  const target = new URL(options.targetOrigin);
  if (target.protocol !== 'http:' || target.hostname !== '127.0.0.1' || !target.port) {
    throw new Error('Tunnel auth forwarder targetOrigin must be http://127.0.0.1:<port>');
  }
  const routes = options.routes ?? WEKNORA_TUNNEL_ROUTES;
  const targetPort = Number(target.port);
  const targetHost = target.host;
  let boundHost = '';
  let closed = false;

  const isAuthorizedTunnelRequest = (req: IncomingMessage): boolean => {
    if (closed) return false;
    if (!isLoopbackAddress(req.socket.remoteAddress)) return false;
    if (!boundHost || req.headers.host !== boundHost) return false;
    if (hasForbiddenBrowserHeader(req.headers)) return false;
    const method = (req.method ?? 'GET').toUpperCase();
    const pathAndQuery = req.url ?? '';
    if (!pathAndQuery.startsWith(TUNNEL_PREFIX)) return false;
    return matchTunnelRoute(routes, REMOTE_TUNNEL_STREAM_KIND.HTTP, method, pathAndQuery);
  };

  const server: Server = http.createServer((req: IncomingMessage, res: ServerResponse) => {
    if (!isAuthorizedTunnelRequest(req)) {
      res.writeHead(403, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
      res.end(JSON.stringify({ error: 'Route forbidden by Nimi tunnel allowlist.' }));
      return;
    }

    const rawUrl = req.url ?? '';
    const upstreamPath = `${WORKER_PREFIX}${rawUrl.slice(TUNNEL_PREFIX.length)}`;
    const upstreamReq = http.request(
      {
        hostname: '127.0.0.1',
        port: targetPort,
        method: req.method,
        path: upstreamPath,
        headers: buildForwardedHeaders(req.headers, targetHost, options.token),
      },
      (upstreamRes) => {
        if (res.destroyed) {
          upstreamRes.destroy();
          return;
        }
        const contentType = String(upstreamRes.headers['content-type'] ?? '').toLowerCase();
        if (contentType.startsWith('text/event-stream')) {
          res.socket?.setNoDelay(true);
        }
        res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
        if (typeof res.flushHeaders === 'function') {
          res.flushHeaders();
        }
        upstreamRes.pipe(res);
      },
    );

    upstreamReq.on('error', () => {
      if (!res.headersSent && !res.destroyed) {
        res.writeHead(502, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify({ error: 'Local workspace backend unavailable.' }));
      } else if (!res.destroyed) {
        res.destroy();
      }
    });
    req.on('aborted', () => upstreamReq.destroy());
    res.on('close', () => {
      if (!res.writableFinished) upstreamReq.destroy();
    });
    req.pipe(upstreamReq);
  });

  server.on('upgrade', (_req: IncomingMessage, socket: Duplex) => {
    socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n');
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      const addr = server.address() as AddressInfo | null;
      if (!addr || addr.port < 1) {
        reject(new Error('Failed to bind tunnel auth forwarder'));
        return;
      }
      boundHost = `127.0.0.1:${addr.port}`;
      resolve();
    });
  });

  return Object.freeze({
    baseUrl: `http://${boundHost}`,
    close: async () => {
      if (closed) return;
      closed = true;
      try {
        server.closeAllConnections();
      } catch {
        // ignore if already closed
      }
      await new Promise<void>((resolve) => {
        try {
          server.close(() => resolve());
        } catch {
          resolve();
        }
      });
    },
  });
}
