import type { NimiElectronLocalAppTunnelProxy, RemoteTunnelRouteRule } from '@nimiplatform/kit/shell/electron/main';
import type { TunnelAuthForwarder } from './tunnel-bridge.js';

export interface WorkspaceLike {
  readonly proof: string;
  readonly controller: AbortController;
  readonly origin: string;
  open(profile: string, resources: string, developmentRoot?: string): Promise<void>;
  stop(): void;
  close(timeoutMs?: number): Promise<void>;
}

export interface TunnelBridgeLike {
  startLocalAppTunnel(options: {
    baseUrl: string;
    routes: readonly RemoteTunnelRouteRule[];
    locationPolicy: 'strip';
    onClosed?: (reason?: unknown) => void;
  }): Promise<NimiElectronLocalAppTunnelProxy>;
}

export interface WorkspaceSessionControllerDeps {
  readonly createWorkspace: () => WorkspaceLike;
  readonly createForwarder: (options: {
    readonly targetOrigin: string;
    readonly token: string;
    readonly routes: readonly RemoteTunnelRouteRule[];
  }) => Promise<TunnelAuthForwarder>;
  readonly getBridge: () => TunnelBridgeLike | undefined;
  readonly routes: readonly RemoteTunnelRouteRule[];
  readonly resetAccountScopedRenderer: () => void;
  readonly logError?: (message: string) => void;
}

export function createWorkspaceSessionController(deps: WorkspaceSessionControllerDeps) {
  let workspace: WorkspaceLike | undefined;
  let opening: Promise<void> | undefined;
  let tunnelForwarder: TunnelAuthForwarder | undefined;
  let tunnelProxy: NimiElectronLocalAppTunnelProxy | undefined;
  let tunnelEpoch = 0;
  let workspaceEpoch = 0;
  let tunnelSerial: Promise<void> = Promise.resolve();
  const pendingShutdowns = new Set<Promise<void>>();
  let quitting = false;

  const logError = deps.logError ?? ((message: string) => {
    process.stderr.write(`${message}\n`);
  });

  function trackShutdown(task: Promise<void>): Promise<void> {
    pendingShutdowns.add(task);
    void task.finally(() => {
      pendingShutdowns.delete(task);
    });
    return Promise.allSettled([...pendingShutdowns]).then(() => undefined);
  }

  function enqueueTunnel<T>(task: () => Promise<T>): Promise<T> {
    const next = tunnelSerial.then(task, task);
    tunnelSerial = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  async function closeActiveTunnelHandles(): Promise<void> {
    const proxy = tunnelProxy;
    const forwarder = tunnelForwarder;
    tunnelProxy = undefined;
    tunnelForwarder = undefined;
    tunnelEpoch = 0;
    await Promise.allSettled([
      proxy ? proxy.close().catch(() => undefined) : Promise.resolve(),
      forwarder ? forwarder.close().catch(() => undefined) : Promise.resolve(),
    ]);
  }

  function stopTunnel(): Promise<void> {
    return trackShutdown(enqueueTunnel(() => closeActiveTunnelHandles()));
  }

  function stopWorkspace(): Promise<void> {
    workspaceEpoch += 1;
    const worker = workspace;
    workspace = undefined;
    opening = undefined;
    // Synchronously abort active AI/retrieval/voice calls and kill child processes
    // before awaiting async tunnel/process drain.
    worker?.stop();
    const drain = Promise.allSettled([
      enqueueTunnel(() => closeActiveTunnelHandles()),
      worker ? worker.close().catch(() => undefined) : Promise.resolve(),
    ]).then(() => undefined);
    return trackShutdown(drain);
  }

  async function startWorkspaceTunnelUnlocked(
    activeBridge: TunnelBridgeLike,
    worker: WorkspaceLike,
    epoch: number,
  ): Promise<void> {
    if (epoch !== workspaceEpoch || worker.controller.signal.aborted || quitting || !worker.origin) {
      return;
    }
    if (tunnelProxy && tunnelEpoch === epoch) {
      return;
    }
    await closeActiveTunnelHandles();
    if (epoch !== workspaceEpoch || worker.controller.signal.aborted || quitting || !worker.origin) {
      return;
    }

    const forwarder = await deps.createForwarder({
      targetOrigin: worker.origin,
      token: worker.proof,
      routes: deps.routes,
    });

    if (epoch !== workspaceEpoch || worker.controller.signal.aborted || quitting) {
      await forwarder.close().catch(() => undefined);
      return;
    }

    let proxy: NimiElectronLocalAppTunnelProxy;
    try {
      proxy = await activeBridge.startLocalAppTunnel({
        baseUrl: forwarder.baseUrl,
        routes: deps.routes,
        locationPolicy: 'strip',
        onClosed: (reason) => {
          if (tunnelProxy === proxy) {
            tunnelProxy = undefined;
            tunnelEpoch = 0;
          }
          if (tunnelForwarder === forwarder) {
            tunnelForwarder = undefined;
          }
          void forwarder.close().catch(() => undefined);
          if (!quitting && epoch === workspaceEpoch && reason !== undefined && reason !== '') {
            logError(`[weknora-tunnel] closed: ${String(reason)}`);
          }
        },
      });
    } catch (error) {
      await forwarder.close().catch(() => undefined);
      throw error;
    }

    if (epoch !== workspaceEpoch || worker.controller.signal.aborted || quitting) {
      await proxy.close().catch(() => undefined);
      await forwarder.close().catch(() => undefined);
      return;
    }

    tunnelForwarder = forwarder;
    tunnelProxy = proxy;
    tunnelEpoch = epoch;
  }

  function ensureWorkspaceTunnel(worker: WorkspaceLike, epoch: number): Promise<void> {
    const activeBridge = deps.getBridge();
    if (!activeBridge) return Promise.resolve();
    return enqueueTunnel(() =>
      startWorkspaceTunnelUnlocked(activeBridge, worker, epoch).catch((error: unknown) => {
        if (epoch === workspaceEpoch && !worker.controller.signal.aborted && !quitting) {
          logError(`[weknora-tunnel] ${error instanceof Error ? error.message : String(error)}`);
        }
      }),
    );
  }

  async function openWorkspace(
    profile: string,
    resources: string,
    developmentRoot?: string,
  ): Promise<{ origin: string }> {
    if (quitting) throw new Error('WeKnora is shutting down');
    if (pendingShutdowns.size > 0) {
      await Promise.allSettled([...pendingShutdowns]);
    }
    if (quitting) throw new Error('WeKnora is shutting down');

    if (!workspace || workspace.controller.signal.aborted) {
      const epoch = ++workspaceEpoch;
      const worker = deps.createWorkspace();
      workspace = worker;
      opening = worker
        .open(profile, resources, developmentRoot)
        .then(async () => {
          if (epoch !== workspaceEpoch || worker.controller.signal.aborted || quitting) {
            throw new Error('WeKnora workspace session superseded');
          }
          await ensureWorkspaceTunnel(worker, epoch);
        })
        .catch(async (error) => {
          if (workspace === worker) {
            await stopWorkspace();
          } else {
            await worker.close().catch(() => undefined);
          }
          throw error;
        });
    }

    const worker = workspace;
    await opening;
    worker.controller.signal.throwIfAborted();
    return { origin: worker.origin };
  }

  function onSessionReady(): Promise<void> {
    if (!quitting && workspace && workspace.origin && !workspace.controller.signal.aborted) {
      return ensureWorkspaceTunnel(workspace, workspaceEpoch);
    }
    return Promise.resolve();
  }

  // Unconditional invalidation teardown: NEVER retain workspace, tunnel, or
  // renderer state based on `cause.retryable`.
  function onSessionInvalidated(_cause?: unknown): Promise<void> {
    const teardown = stopWorkspace();
    deps.resetAccountScopedRenderer();
    return teardown;
  }

  async function shutdown(): Promise<void> {
    quitting = true;
    await stopWorkspace();
    await tunnelSerial;
  }

  return {
    openWorkspace,
    onSessionReady,
    onSessionInvalidated,
    stopTunnel,
    stopWorkspace,
    shutdown,
    getActiveWorkspace: () => (workspace && !workspace.controller.signal.aborted ? workspace : undefined),
    isQuitting: () => quitting,
  };
}
