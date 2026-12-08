// Package main is the main package for the WeKnora server
// It contains the main function and the entry point for the server
//
// @title           WeKnora API
// @version         1.0
// @description     WeKnora 知识库管理系统 API 文档
// @termsOfService  http://swagger.io/terms/
//
// @contact.name   WeKnora Github
// @contact.url    https://github.com/Tencent/WeKnora
//
// @BasePath  /api/v1
//
// @securityDefinitions.apikey Bearer
// @in header
// @name Authorization
// @description 用户登录认证：输入 Bearer {token} 格式的 JWT 令牌

// @securityDefinitions.apikey ApiKeyAuth
// @in header
// @name X-API-Key
// @description API Key 认证：空间 Key 固定访问所属空间；平台 Key 调用空间接口时需同时传 X-Tenant-ID
package main

import (
	"context"
	"crypto/subtle"
	"fmt"
	"github.com/Tencent/WeKnora/internal/nimihost"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	docclient "github.com/Tencent/WeKnora/docreader/client"
	"github.com/Tencent/WeKnora/internal/application/service"
	"github.com/Tencent/WeKnora/internal/config"
	"github.com/Tencent/WeKnora/internal/container"
	"github.com/Tencent/WeKnora/internal/envfile"
	"github.com/Tencent/WeKnora/internal/handler"
	"github.com/Tencent/WeKnora/internal/logger"
	"github.com/Tencent/WeKnora/internal/runtime"
	"github.com/Tencent/WeKnora/internal/types/interfaces"
)

func main() {
	var hostProof string
	if nimihost.Enabled {
		hostProof = os.Getenv("WEKNORA_HOST_PROOF")
		_ = os.Unsetenv("WEKNORA_HOST_PROOF")
		if len(hostProof) != 64 {
			fmt.Fprintln(os.Stderr, "Missing WeKnora host proof")
			os.Exit(1)
		}
		if err := nimihost.Start(); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		gin.DefaultWriter, gin.DefaultErrorWriter = os.Stderr, os.Stderr
		docclient.Logger.SetOutput(os.Stderr)
	}
	// Load dotenv configuration before any container provider reads it.
	// Explicit ENV_FILE is honored on every build; automatic .env.lite
	// discovery is scoped to Lite builds (internal/handler.Edition is
	// injected at build time), so a standard binary built in the repo root
	// never picks up Lite defaults. Process variables remain authoritative.
	if !nimihost.Enabled {
		if err := envfile.Load(handler.Edition == "lite"); err != nil {
			fmt.Fprintf(os.Stderr, "warning: %v\n", err)
		}
	}
	// Dotenv loading happens after the logger package initialized, so
	// re-apply file-based LOG_LEVEL / LOG_PATH (mirrors cmd/desktop).
	logger.ConfigureFromEnv()
	// Set Gin mode
	if os.Getenv("GIN_MODE") == "release" {
		gin.SetMode(gin.ReleaseMode)
	} else {
		gin.SetMode(gin.DebugMode)
	}
	// Mute Gin's per-route registration spam (one line per route × ~150
	// routes) — replaced by a single summary printed after router build.
	runtime.SilenceGinRouteSpam()
	// Print the env banner before container build so operators see what
	// config landed even when DB / storage init fails.
	runtime.LogStartupEnv(context.Background())
	runtime.MarkServerStarted()

	// Build dependency injection container
	c := container.BuildContainer(runtime.GetContainer())

	// One-shot bootstrap hooks (e.g. promote env-named user to system
	// admin). Best-effort: never aborts startup — see bootstrap.go.
	runStartupBootstrap(c)

	// Run application
	err := c.Invoke(func(
		cfg *config.Config,
		router *gin.Engine,
		resourceCleaner interfaces.ResourceCleaner,
		systemSettingSvc interfaces.SystemSettingService,
		modelCatalogSvc *service.ModelCatalogService,
	) error {
		// Create HTTP server
		server := &http.Server{
			Handler: router,
		}

		addr := fmt.Sprintf("%s:%d", cfg.Server.Host, cfg.Server.Port)
		if nimihost.Enabled {
			handler.SetLiteSetupToken(hostProof)
			addr = "127.0.0.1:0"
			server.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if subtle.ConstantTimeCompare([]byte(r.Header.Get("X-WeKnora-Process")), []byte(hostProof)) != 1 {
					http.Error(w, "WeKnora host required", http.StatusForbidden)
					return
				}
				r.Header.Del("X-WeKnora-Process")
				// Retain the upstream route table for RBAC and command discovery. In the
				// supervised edition provider administration belongs to Nimi's AI settings.
				if !nimiBusinessRoute(r.Method, r.URL.Path) {
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(http.StatusForbidden)
					_, _ = w.Write([]byte(`{"success":false,"message":"Configure AI models in Nimi model settings."}`))
					return
				}
				router.ServeHTTP(w, r)
			})
		}
		listener, err := listenWithRetry(addr, 10, 300*time.Millisecond)
		if err != nil {
			return fmt.Errorf("failed to start server: %v", err)
		}

		if nimihost.Enabled {
			if err := nimihost.Ready(listener.Addr().(*net.TCPAddr).Port); err != nil {
				_ = listener.Close()
				return err
			}
		}
		ctx, done := context.WithCancel(context.Background())
		modelCatalogSvc.Start(ctx)

		// Start the system_settings pubsub subscriber. Runs in its own
		// goroutine and exits when ctx is cancelled at shutdown. Best-
		// effort: an error here only warns (Redis may legitimately be
		// disabled in lite-mode deployments — the service no-ops in
		// that case anyway).
		if err := systemSettingSvc.SubscribeRedis(ctx); err != nil {
			logger.Warnf(ctx, "[system_settings] subscribe failed: %v", err)
		}

		signals := make(chan os.Signal, 1)
		signal.Notify(signals, shutdownSignals...)
		go func() {
			select {
			case <-signals:
			case <-nimihost.Disconnected():
			}
			logger.Infof(context.Background(), "Starting server shutdown")

			drainBudget, cleanupBudget := runtime.ShutdownBudgets(cfg.Server.ShutdownTimeout)
			shutdownCtx, shutdownCancel := context.WithTimeout(context.Background(), drainBudget)
			defer shutdownCancel()

			// Second signal → force close all connections immediately.
			go func() {
				sig := <-signals
				logger.Warnf(context.Background(), "Received second signal: %v, forcing shutdown...", sig)
				server.Close()
			}()

			// Do NOT close the listener manually before Shutdown. Serve would
			// return the raw accept error ("use of closed network connection")
			// instead of ErrServerClosed, and logger.Fatalf → os.Exit(1) would
			// kill the process before ResourceCleaner runs. Shutdown closes
			// listeners first, so the port is released before the drain.
			if err := server.Shutdown(shutdownCtx); err != nil {
				logger.Errorf(context.Background(), "Server forced to shutdown: %v", err)
				server.Close()
			}

			logger.Info(context.Background(), "Cleaning up resources...")
			// Fresh context sized from the reserved slice of ShutdownTimeout.
			// Drain must not hand cleanup an already-expired context, and the
			// two slices must still add up to one supervisor grace period.
			cleanupCtx, cleanupCancel := context.WithTimeout(context.Background(), cleanupBudget)
			defer cleanupCancel()
			errs := resourceCleaner.Cleanup(cleanupCtx)
			if len(errs) > 0 {
				logger.Errorf(context.Background(), "Errors occurred during resource cleanup: %v", errs)
			}
			logger.Info(context.Background(), "Server has exited")
			done()
		}()

		runtime.LogGinRouteCount(context.Background())
		logger.Infof(context.Background(), "Server is running at %s", addr)
		if err := server.Serve(listener); err != nil && err != http.ErrServerClosed {
			return fmt.Errorf("server error: %v", err)
		}

		<-ctx.Done()
		return nil
	})
	if err != nil {
		logger.Fatalf(context.Background(), "Failed to run application: %v", err)
	}
}

func nimiBusinessRoute(method, path string) bool {
	if method == http.MethodOptions {
		return true
	}
	const models = "/api/v1/models"
	if path == models {
		return method == http.MethodGet
	}
	if tail, ok := strings.CutPrefix(path, models+"/"); ok {
		id, part, _ := strings.Cut(tail, "/")
		if !strings.HasPrefix(id, "nimi-") {
			return false
		}
		return method == http.MethodGet && part == "" || method == http.MethodPost && part == "debug"
	}
	if tail, ok := strings.CutPrefix(path, "/api/v1/initialization/"); ok {
		return strings.HasPrefix(tail, "config/") || strings.HasPrefix(tail, "initialize/") || strings.HasPrefix(tail, "extract/")
	}
	return true
}
