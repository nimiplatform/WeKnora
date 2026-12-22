import assert from 'node:assert/strict';
import test from 'node:test';
import { createWorkspaceSessionController } from '../../dist-electron/session-controller.js';
import { buildDocreaderPythonArgs } from '../../dist-electron/workspace.js';

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createFakeWorkspace(id, options = {}) {
  const controller = new AbortController();
  const events = [];
  let closed = false;
  const workspace = {
    id,
    proof: id.repeat(16).slice(0, 64),
    controller,
    origin: '',
    events,
    async open(profile, resources, developmentRoot) {
      events.push({ op: 'open', profile, resources, developmentRoot });
      if (options.openGate) await options.openGate.promise;
      controller.signal.throwIfAborted();
      workspace.origin = `http://127.0.0.1:${41000 + Number(id.replace(/\D/g, '') || 1)}`;
    },
    stop() {
      if (controller.signal.aborted) return;
      events.push('stop');
      controller.abort();
      workspace.origin = '';
    },
    async close() {
      workspace.stop();
      if (options.closeGate) await options.closeGate.promise;
      if (!closed) {
        closed = true;
        events.push('close');
      }
    },
  };
  return workspace;
}

test('onSessionInvalidated unconditionally tears down workspace, tunnel, active calls, and renderer even when cause.retryable is true', async () => {
  const workers = [];
  const tunnelCloses = [];
  const forwarderCloses = [];
  let rendererResets = 0;

  const controller = createWorkspaceSessionController({
    createWorkspace: () => {
      const worker = createFakeWorkspace(`w${workers.length + 1}`);
      workers.push(worker);
      return worker;
    },
    createForwarder: async ({ targetOrigin }) => ({
      baseUrl: `${targetOrigin}/fwd`,
      close: async () => {
        forwarderCloses.push(targetOrigin);
      },
    }),
    getBridge: () => ({
      startLocalAppTunnel: async ({ baseUrl }) => ({
        close: async () => {
          tunnelCloses.push(baseUrl);
        },
      }),
    }),
    routes: [{ path: '/api/knowledge/knowledge-bases', methods: ['GET'], websocket: false }],
    resetAccountScopedRenderer: () => {
      rendererResets += 1;
    },
    logError: () => {},
  });

  const opened = await controller.openWorkspace('/profile', '/resources', undefined);
  assert.equal(opened.origin, 'http://127.0.0.1:41001');
  assert.equal(controller.getActiveWorkspace(), workers[0]);

  let retrievalAborted = false;
  let voiceAborted = false;
  workers[0].controller.signal.addEventListener('abort', () => {
    retrievalAborted = true;
    voiceAborted = true;
  });

  await controller.onSessionInvalidated({ retryable: true, reasonCode: 'RUNTIME_CLIENT_CONTEXT_INVALID' });

  assert.equal(workers[0].controller.signal.aborted, true);
  assert.equal(retrievalAborted, true);
  assert.equal(voiceAborted, true);
  assert.equal(controller.getActiveWorkspace(), undefined);
  assert.equal(rendererResets, 1);
  assert.equal(tunnelCloses.length, 1);
  assert.equal(forwarderCloses.length, 1);
  assert.deepEqual(workers[0].events.slice(-2), ['stop', 'close']);

  // A new session after invalidation starts a fresh workspace cleanly.
  const reopened = await controller.openWorkspace('/profile', '/resources', undefined);
  assert.equal(reopened.origin, 'http://127.0.0.1:41002');
  assert.equal(controller.getActiveWorkspace(), workers[1]);
  await controller.shutdown();
});

test('tunnel stop/start is serialized and never commits a stale tunnel across concurrent session invalidation', async () => {
  const workers = [];
  let activeTunnels = 0;
  let maxConcurrentTunnels = 0;
  let startCount = 0;
  const firstTunnelGate = deferred();
  const staleClosed = [];

  const controller = createWorkspaceSessionController({
    createWorkspace: () => {
      const worker = createFakeWorkspace(`w${workers.length + 1}`);
      workers.push(worker);
      return worker;
    },
    createForwarder: async ({ targetOrigin }) => ({
      baseUrl: `${targetOrigin}/fwd`,
      close: async () => {},
    }),
    getBridge: () => ({
      startLocalAppTunnel: async ({ baseUrl }) => {
        const idx = ++startCount;
        if (idx === 1) {
          await firstTunnelGate.promise;
        }
        activeTunnels += 1;
        maxConcurrentTunnels = Math.max(maxConcurrentTunnels, activeTunnels);
        let closed = false;
        return {
          close: async () => {
            if (closed) return;
            closed = true;
            activeTunnels -= 1;
            staleClosed.push({ idx, baseUrl });
          },
        };
      },
    }),
    routes: [{ path: '/api/knowledge/knowledge-bases', methods: ['GET'], websocket: false }],
    resetAccountScopedRenderer: () => {},
    logError: () => {},
  });

  // Start opening workspace #1; its tunnel start pauses on firstTunnelGate.
  const openFirst = controller.openWorkspace('/profile', '/resources', undefined);
  await new Promise((resolve) => setImmediate(resolve));

  // Trigger a duplicate onSessionReady and an invalidation while tunnel #1 is still starting.
  const dupReady = controller.onSessionReady();
  const invalidated = controller.onSessionInvalidated({ retryable: true });

  // Release tunnel #1 now that epoch #1 was already invalidated.
  firstTunnelGate.resolve();
  await Promise.allSettled([openFirst, dupReady, invalidated]);

  assert.equal(activeTunnels, 0, 'stale tunnel started before invalidation must be immediately closed');
  assert.equal(staleClosed.length, 1);

  // Open workspace #2 and issue redundant onSessionReady calls -> only one active tunnel at a time.
  const openSecond = await controller.openWorkspace('/profile', '/resources', undefined);
  assert.equal(openSecond.origin, 'http://127.0.0.1:41002');
  await Promise.all([controller.onSessionReady(), controller.onSessionReady()]);

  assert.equal(activeTunnels, 1);
  assert.equal(maxConcurrentTunnels, 1, 'serialized tunnel queue must never allow overlapping tunnels');

  await controller.shutdown();
  assert.equal(activeTunnels, 0);
});

test('buildDocreaderPythonArgs enforces -I -B -X utf8 isolated zero-bytecode execution', () => {
  const args = buildDocreaderPythonArgs('D:\\work\\WeKnora');
  assert.deepEqual(args.slice(0, 5), ['-I', '-B', '-X', 'utf8', '-u']);
  assert.equal(args[5], '-c');
  assert.match(args[6], /runpy\.run_module\("docreader\.main", run_name="__main__"\)/u);
  assert.equal(args[7], 'D:\\work\\WeKnora');
});
