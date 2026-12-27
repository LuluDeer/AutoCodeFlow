import {
  CallHandler,
  ExecutionContext,
  HttpException,
  HttpStatus,
} from "@nestjs/common";
import {
  GUARDS_METADATA,
  HTTP_CODE_METADATA,
  PATH_METADATA,
} from "@nestjs/common/constants";
import { Reflector } from "@nestjs/core";
import type { Request, Response } from "express";
import { Subject, lastValueFrom, of, throwError } from "rxjs";
import { IS_PUBLIC_KEY } from "../../../../common/decorators/public.decorator";
import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { SKIP_TIMEOUT_KEY } from "../../../../common/decorators/skip-timeout.decorator";
import { WRITE_GUARD_KEY } from "../../../../common/decorators/write-guard.decorator";
import { JwtAuthGuard } from "../../../../common/guards/jwt-auth.guard";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import type { EventLoopWatchdogService } from "../../event-loop-watchdog.service";
import { TrafficLaneInterceptor } from "../traffic-lane.interceptor";
import { TrafficLaneService } from "../traffic-lane.service";
import {
  DEFAULT_BACKGROUND_DATA_CAP,
  DEFAULT_DIAGNOSTIC_SNAPSHOT_RING_SIZE,
  DEFAULT_INTERACTIVE_CAP,
  DEFAULT_MAX_INFLIGHT_TRACKED,
  RETRY_AFTER_HEADER,
  TRAFFIC_LANE_HEADER,
} from "../traffic-lane.types";
import {
  classifyTrafficLane,
  renderTrafficLanePrometheusMetrics,
  sanitizeRoutePattern,
} from "../traffic-lane.util";
import { TrafficLanesController } from "../traffic-lanes.controller";

interface MockHttpContextBundle {
  context: ExecutionContext;
  headers: Record<string, string>;
  req: Partial<Request> & {
    traceId?: string;
    user?: Partial<AuthUser> | { userId?: number };
  };
}

function createMockHttpContext(opts: {
  method?: string;
  url: string;
  baseUrl?: string;
  routePath?: string;
  traceId?: string;
  reqHeaders?: Record<string, string>;
  user?: Partial<AuthUser> | { userId?: number };
  body?: unknown;
  handler?: (...args: unknown[]) => unknown;
  targetClass?: new (...args: unknown[]) => unknown;
}): MockHttpContextBundle {
  const headers: Record<string, string> = {};
  const req = {
    method: opts.method ?? "GET",
    originalUrl: opts.url,
    url: opts.url,
    path: opts.url.split("?")[0],
    baseUrl: opts.baseUrl ?? "",
    route: opts.routePath ? { path: opts.routePath } : undefined,
    traceId: opts.traceId,
    headers: opts.reqHeaders ?? {},
    user: opts.user,
    body: opts.body,
  };
  const res = {
    headersSent: false,
    setHeader(name: string, value: string) {
      headers[name] = String(value);
    },
  } as unknown as Response;

  const context = {
    getType: () => "http",
    getHandler: () => opts.handler,
    getClass: () => opts.targetClass,
    switchToHttp: () => ({
      getRequest: () => req,
      getResponse: () => res,
    }),
  } as unknown as ExecutionContext;

  return { context, headers, req };
}

describe("TrafficLane classifier & bulkhead service (BE-9)", () => {
  describe("classifyTrafficLane (3-lane route classification)", () => {
    it.each([
      ["POST", "/auth/login"],
      ["GET", "/api/auth/me"],
      ["GET", "/health"],
      ["GET", "/api/health/ready"],
      ["POST", "/approvals/123/approve"],
      ["GET", "/api/approval-center/inbox"],
      ["POST", "/kill-switch/trigger"],
      ["GET", "/api/agent/kill-switch"],
      ["GET", "/api/runtime-ops/traffic-lanes/status"],
      ["POST", "/api/runtime-ops/export"], // control always takes precedence over export
      ["POST", "/api/executions/callback"],
      ["POST", "/executions/callback"],
      ["POST", "/api/executors/pull"],
      ["POST", "/api/executors/heartbeat"],
      ["POST", "/api/executors/register"],
    ])("classifies %s %s into control lane", (method, routePath) => {
      expect(classifyTrafficLane(method, routePath)).toBe("control");
    });

    it.each([
      ["GET", "/workbench/overview"],
      ["GET", "/api/workbench/cards"],
      ["POST", "/agent/sessions"],
      ["GET", "/api/agent/sessions/abc-123/messages"],
      ["POST", "/agent-plan/draft"],
      ["POST", "/api/agent/goal-controller/step"],
      ["POST", "/roundtables/rt-1/turns"],
      ["POST", "/v1/messages"],
      ["POST", "/api/v1/messages"],
      ["POST", "/v1/chat/completions"],
      ["POST", "/api/v1/chat/completions"],
      ["GET", "/api/projects/42"], // safe interactive default for normal workbench routes
    ])("classifies %s %s into interactive lane", (method, routePath) => {
      expect(classifyTrafficLane(method, routePath)).toBe("interactive");
    });

    it.each([
      ["GET", "/audit/logs"],
      ["GET", "/api/audit/logs?limit=1000&token=secret"],
      ["GET", "/executions"],
      ["GET", "/cost-attribution/summary"],
      ["GET", "/api/evals/runs"],
      ["GET", "/activity-replay"],
      ["GET", "/api/employees/7/activity-replay"],
      ["POST", "/compliance-export/generate"],
      ["POST", "/api/audit/compliance-export/generate"],
      ["POST", "/diagnostic-bundle/build"],
      ["POST", "/api/health/diagnostic-bundle/export"],
      ["GET", "/api/kb-watch/radar"],
      ["GET", "/export/tasks.csv"],
      ["POST", "/api/tasks/export"],
    ])("classifies %s %s into background_data lane", (method, routePath) => {
      expect(classifyTrafficLane(method, routePath)).toBe("background_data");
    });

    it("enforces segment boundaries so similar prefixes do not misclassify", () => {
      expect(classifyTrafficLane("GET", "/api/authorizations")).toBe(
        "interactive",
      );
      expect(classifyTrafficLane("GET", "/api/healthy-habits")).toBe(
        "interactive",
      );
      expect(classifyTrafficLane("GET", "/api/auditorium")).toBe("interactive");
    });
  });

  describe("bulkhead shedding (429 + Retry-After) & lane isolation", () => {
    it("uses sensible default caps (control=null, interactive=64, background_data=16)", () => {
      const service = new TrafficLaneService();
      const status = service.getStatus();
      const byLane = Object.fromEntries(status.lanes.map((l) => [l.lane, l]));

      expect(byLane.control.cap).toBeNull();
      expect(byLane.control.reserved).toBe(true);
      expect(byLane.interactive.cap).toBe(DEFAULT_INTERACTIVE_CAP);
      expect(byLane.interactive.reserved).toBe(false);
      expect(byLane.background_data.cap).toBe(DEFAULT_BACKGROUND_DATA_CAP);
      expect(status.maxTrackedInFlight).toBe(DEFAULT_MAX_INFLIGHT_TRACKED);
      expect(status.snapshotRingCapacity).toBe(
        DEFAULT_DIAGNOSTIC_SNAPSHOT_RING_SIZE,
      );
    });

    it("sheds saturated background_data with 429 + Retry-After while control and interactive stay admitted", async () => {
      const now = new Date("2026-12-27T05:00:00.000Z");
      const service = new TrafficLaneService(null, null, {
        interactiveCap: 3,
        backgroundDataCap: 2,
        retryAfterSeconds: 4,
        clock: () => now,
      });
      const interceptor = new TrafficLaneInterceptor(service);

      // Hold 2 in-flight background_data requests to saturate the lane.
      const bg1$ = new Subject<string>();
      const bg2$ = new Subject<string>();
      const ctxBg1 = createMockHttpContext({
        method: "GET",
        url: "/api/audit/logs",
        baseUrl: "/api/audit",
        routePath: "/logs",
        traceId: "bg-1",
      });
      const ctxBg2 = createMockHttpContext({
        method: "POST",
        url: "/api/compliance-export/generate",
        baseUrl: "/api/compliance-export",
        routePath: "/generate",
        traceId: "bg-2",
      });

      const sub1 = interceptor
        .intercept(ctxBg1.context, { handle: () => bg1$.asObservable() })
        .subscribe();
      const sub2 = interceptor
        .intercept(ctxBg2.context, { handle: () => bg2$.asObservable() })
        .subscribe();

      expect(ctxBg1.headers[TRAFFIC_LANE_HEADER]).toBe("background_data");
      expect(ctxBg2.headers[TRAFFIC_LANE_HEADER]).toBe("background_data");

      // 3rd background_data request MUST be shed with 429 + Retry-After.
      const ctxBg3 = createMockHttpContext({
        method: "GET",
        url: "/api/executions",
        baseUrl: "/api/executions",
        routePath: "/",
        traceId: "bg-3",
      });
      let shedError: unknown = null;
      try {
        interceptor.intercept(ctxBg3.context, { handle: () => of("never") });
      } catch (err) {
        shedError = err;
      }

      expect(shedError).toBeInstanceOf(HttpException);
      expect((shedError as HttpException).getStatus()).toBe(
        HttpStatus.TOO_MANY_REQUESTS,
      );
      expect(ctxBg3.headers[TRAFFIC_LANE_HEADER]).toBe("background_data");
      expect(ctxBg3.headers[RETRY_AFTER_HEADER]).toBe("4");

      // While background_data is 100% saturated, interactive MUST stay admitted.
      const ctxInteractive = createMockHttpContext({
        method: "POST",
        url: "/api/v1/messages",
        baseUrl: "/api/v1",
        routePath: "/messages",
        traceId: "int-1",
      });
      const interactiveRes = await lastValueFrom(
        interceptor.intercept(ctxInteractive.context, {
          handle: () => of({ ok: true }),
        }),
      );
      expect(interactiveRes).toEqual({ ok: true });
      expect(ctxInteractive.headers[TRAFFIC_LANE_HEADER]).toBe("interactive");
      expect(ctxInteractive.headers[RETRY_AFTER_HEADER]).toBeUndefined();

      // While background_data is 100% saturated, control MUST stay admitted.
      const ctxControl = createMockHttpContext({
        method: "GET",
        url: "/api/health/ready",
        baseUrl: "/api/health",
        routePath: "/ready",
        traceId: "ctl-1",
      });
      const controlRes = await lastValueFrom(
        interceptor.intercept(ctxControl.context, {
          handle: () => of({ status: "ok" }),
        }),
      );
      expect(controlRes).toEqual({ status: "ok" });
      expect(ctxControl.headers[TRAFFIC_LANE_HEADER]).toBe("control");

      // Check live status counts before draining bg1/bg2.
      const midStatus = service.getStatus();
      const midBg = midStatus.lanes.find((l) => l.lane === "background_data")!;
      expect(midBg.inFlight).toBe(2);
      expect(midBg.cap).toBe(2);
      expect(midBg.utilizationPct).toBe(100);
      expect(midBg.sheddingActive).toBe(true);
      expect(midBg.totalAdmitted).toBe(2);
      expect(midBg.totalShed).toBe(1);

      // Drain bg1 -> background_data admits again cleanly.
      bg1$.next("done");
      bg1$.complete();
      sub1.unsubscribe();

      const ctxBg4 = createMockHttpContext({
        method: "GET",
        url: "/api/cost-attribution/summary",
        traceId: "bg-4",
      });
      const bg4Res = await lastValueFrom(
        interceptor.intercept(ctxBg4.context, {
          handle: () => of("recovered"),
        }),
      );
      expect(bg4Res).toBe("recovered");

      bg2$.complete();
      sub2.unsubscribe();

      const finalBg = service
        .getStatus()
        .lanes.find((l) => l.lane === "background_data")!;
      expect(finalBg.inFlight).toBe(0);
      expect(finalBg.totalCompleted).toBe(3);
      expect(finalBg.totalShed).toBe(1);
    });

    it("keeps control lane reserved and unbounded even when interactive is saturated", () => {
      const service = new TrafficLaneService(null, null, {
        interactiveCap: 1,
        backgroundDataCap: 1,
      });

      const int1 = service.tryAcquire("interactive");
      expect(int1.admitted).toBe(true);
      const int2 = service.tryAcquire("interactive");
      expect(int2.admitted).toBe(false);

      // Control lane remains unrestricted regardless of concurrency.
      for (let i = 0; i < 10; i += 1) {
        const ctl = service.tryAcquire("control");
        expect(ctl.admitted).toBe(true);
        expect(ctl.cap).toBeNull();
      }
    });

    it("bypasses permit acquisition for 20 open GET /api/executions/stream SSE requests (@SkipTimeout / Accept / isSsePath)", async () => {
      const service = new TrafficLaneService(null, null, {
        interactiveCap: 8,
        backgroundDataCap: 4,
      });
      const reflector = new Reflector();
      const interceptor = new TrafficLaneInterceptor(service, reflector);

      const sseHandler = () => undefined;
      Reflect.defineMetadata(SKIP_TIMEOUT_KEY, true, sseHandler);

      const openStreams: Array<{
        subject: Subject<string>;
        sub: { unsubscribe: () => void };
      }> = [];

      // 10 open SSE streams decorated with @SkipTimeout() + 10 with Accept: text/event-stream
      for (let i = 0; i < 20; i += 1) {
        const subject = new Subject<string>();
        const ctx = createMockHttpContext({
          method: "GET",
          url: "/api/executions/stream",
          baseUrl: "/api/executions",
          routePath: "/stream",
          traceId: `sse-${i}`,
          ...(i < 10
            ? { handler: sseHandler }
            : { reqHeaders: { accept: "text/event-stream" } }),
        });
        const sub = interceptor
          .intercept(ctx.context, { handle: () => subject.asObservable() })
          .subscribe();
        openStreams.push({ subject, sub });
      }

      // Also verify /logs/stream fallback via isSsePath(req) without @SkipTimeout or Accept header
      const logStreamSubject = new Subject<string>();
      const logStreamCtx = createMockHttpContext({
        method: "GET",
        url: "/api/tasks/1/executions/2/logs/stream",
        baseUrl: "/api/tasks",
        routePath: "/:id/executions/:execId/logs/stream",
        traceId: "sse-logs",
      });
      const logStreamSub = interceptor
        .intercept(logStreamCtx.context, {
          handle: () => logStreamSubject.asObservable(),
        })
        .subscribe();

      // Zero background_data permits must be consumed while all 21 SSE connections stay open.
      const bgStats = service
        .getStatus()
        .lanes.find((l) => l.lane === "background_data")!;
      expect(bgStats.inFlight).toBe(0);
      expect(bgStats.totalAdmitted).toBe(0);
      expect(bgStats.totalShed).toBe(0);

      // A regular background_data request MUST still be admitted without 429.
      const regularCtx = createMockHttpContext({
        method: "GET",
        url: "/api/executions",
        baseUrl: "/api/executions",
        routePath: "/",
        traceId: "bg-regular",
      });
      const regularRes = await lastValueFrom(
        interceptor.intercept(regularCtx.context, {
          handle: () => of({ items: [] }),
        }),
      );
      expect(regularRes).toEqual({ items: [] });
      expect(regularCtx.headers[TRAFFIC_LANE_HEADER]).toBe("background_data");

      for (const s of openStreams) {
        s.subject.complete();
        s.sub.unsubscribe();
      }
      logStreamSubject.complete();
      logStreamSub.unsubscribe();
    });

    it("keeps POST /api/executions/callback in control while shedding POST /api/health/diagnostic-bundle/export under background_data saturation", async () => {
      const service = new TrafficLaneService(null, null, {
        interactiveCap: 4,
        backgroundDataCap: 1,
        retryAfterSeconds: 3,
      });
      const interceptor = new TrafficLaneInterceptor(service, new Reflector());

      // Saturate background_data with 1 in-flight request.
      const bgHold$ = new Subject<string>();
      const bgCtx = createMockHttpContext({
        method: "GET",
        url: "/api/audit/logs",
        traceId: "bg-hold",
      });
      const bgSub = interceptor
        .intercept(bgCtx.context, { handle: () => bgHold$.asObservable() })
        .subscribe();

      // POST /api/health/diagnostic-bundle/export MUST classify into background_data and be shed with 429.
      const diagCtx = createMockHttpContext({
        method: "POST",
        url: "/api/health/diagnostic-bundle/export",
        baseUrl: "/api/health/diagnostic-bundle",
        routePath: "/export",
        traceId: "diag-export",
      });
      let diagErr: unknown = null;
      try {
        interceptor.intercept(diagCtx.context, { handle: () => of("never") });
      } catch (err) {
        diagErr = err;
      }
      expect(diagErr).toBeInstanceOf(HttpException);
      expect((diagErr as HttpException).getStatus()).toBe(
        HttpStatus.TOO_MANY_REQUESTS,
      );
      expect(diagCtx.headers[TRAFFIC_LANE_HEADER]).toBe("background_data");

      // POST /api/executions/callback MUST classify into control and NEVER receive 429.
      const cbCtx = createMockHttpContext({
        method: "POST",
        url: "/api/executions/callback",
        baseUrl: "/api/executions",
        routePath: "/callback",
        traceId: "exec-callback",
      });
      const cbRes = await lastValueFrom(
        interceptor.intercept(cbCtx.context, {
          handle: () => of([{ executionId: "e1", success: true }]),
        }),
      );
      expect(cbRes).toEqual([{ executionId: "e1", success: true }]);
      expect(cbCtx.headers[TRAFFIC_LANE_HEADER]).toBe("control");
      expect(cbCtx.headers[RETRY_AFTER_HEADER]).toBeUndefined();

      bgHold$.complete();
      bgSub.unsubscribe();
    });
  });

  describe("in-flight tracking, sorting, slow detection & error cleanup", () => {
    it("sorts in-flight requests slowest-first, computes slowCount (>2000ms), and filters minElapsedMs", () => {
      let currentMs = Date.parse("2026-12-27T05:00:00.000Z");
      const service = new TrafficLaneService(null, null, {
        clock: () => new Date(currentMs),
      });

      service.trackStart({
        reqId: "req-fast",
        lane: "control",
        method: "GET",
        routePattern: "/api/health",
        userId: 1,
        startedAtMs: currentMs - 500,
      });
      service.trackStart({
        reqId: "req-boundary",
        lane: "interactive",
        method: "POST",
        routePattern: "/api/agent/sessions",
        userId: 2,
        startedAtMs: currentMs - 2000, // exact 2000ms is NOT strictly > 2000ms
      });
      service.trackStart({
        reqId: "req-slow-1",
        lane: "background_data",
        method: "GET",
        routePattern: "/api/audit/logs",
        userId: 3,
        startedAtMs: currentMs - 2001,
      });
      service.trackStart({
        reqId: "req-slow-oldest",
        lane: "background_data",
        method: "POST",
        routePattern: "/api/compliance-export/generate",
        userId: 4,
        startedAtMs: currentMs - 8500,
      });

      const all = service.getInFlight({ minElapsedMs: 0 });
      expect(all.totalInFlight).toBe(4);
      expect(all.slowCount).toBe(2);
      expect(all.items.map((i) => i.reqId)).toEqual([
        "req-slow-oldest",
        "req-slow-1",
        "req-boundary",
        "req-fast",
      ]);
      expect(all.items[0].elapsedMs).toBe(8500);
      expect(all.items[0].isSlow).toBe(true);
      expect(all.items[2].elapsedMs).toBe(2000);
      expect(all.items[2].isSlow).toBe(false);

      const filtered = service.getInFlight({ minElapsedMs: 2500 });
      expect(filtered.totalInFlight).toBe(4);
      expect(filtered.slowCount).toBe(2);
      expect(filtered.filteredCount).toBe(1);
      expect(filtered.items.map((i) => i.reqId)).toEqual(["req-slow-oldest"]);

      // Advance clock so req-boundary becomes slow too.
      currentMs += 100;
      const afterTick = service.getInFlight();
      expect(afterTick.slowCount).toBe(3);
    });

    it("enforces bounded in-flight registry cap (maxTrackedInFlight)", () => {
      const service = new TrafficLaneService(null, null, {
        maxTrackedInFlight: 3,
      });

      expect(
        service.trackStart({
          reqId: "r1",
          lane: "interactive",
          method: "GET",
          routePattern: "/api/workbench",
        }).tracked,
      ).toBe(true);
      expect(
        service.trackStart({
          reqId: "r2",
          lane: "interactive",
          method: "GET",
          routePattern: "/api/workbench",
        }).tracked,
      ).toBe(true);
      expect(
        service.trackStart({
          reqId: "r3",
          lane: "interactive",
          method: "GET",
          routePattern: "/api/workbench",
        }).tracked,
      ).toBe(true);
      expect(
        service.trackStart({
          reqId: "r4",
          lane: "interactive",
          method: "GET",
          routePattern: "/api/workbench",
        }).tracked,
      ).toBe(false);

      const status = service.getStatus();
      expect(status.trackedInFlight).toBe(3);
      expect(status.droppedTrackingCount).toBe(1);

      expect(service.trackEnd("r2")).toBe(true);
      expect(service.trackEnd("r2")).toBe(false); // idempotent
      expect(service.getStatus().trackedInFlight).toBe(2);
    });

    it("cleans up semaphore and in-flight tracking on async error, sync throw, and early unsubscribe", async () => {
      const service = new TrafficLaneService(null, null, {
        backgroundDataCap: 1,
      });
      const interceptor = new TrafficLaneInterceptor(service);

      // 1. Async error in Observable stream
      const ctxErr = createMockHttpContext({
        method: "GET",
        url: "/api/audit/logs",
        traceId: "err-async",
      });
      await expect(
        lastValueFrom(
          interceptor.intercept(ctxErr.context, {
            handle: () => throwError(() => new Error("db timeout")),
          }),
        ),
      ).rejects.toThrow("db timeout");

      expect(service.getStatus().totalInFlight).toBe(0);
      expect(service.getStatus().trackedInFlight).toBe(0);
      expect(
        service.getStatus().lanes.find((l) => l.lane === "background_data")!
          .totalErrored,
      ).toBe(1);

      // 2. Synchronous throw from next.handle()
      const ctxSyncThrow = createMockHttpContext({
        method: "GET",
        url: "/api/audit/logs",
        traceId: "err-sync",
      });
      const throwingNext: CallHandler = {
        handle: () => {
          throw new Error("sync boom");
        },
      };
      expect(() =>
        interceptor.intercept(ctxSyncThrow.context, throwingNext),
      ).toThrow("sync boom");
      expect(service.getStatus().totalInFlight).toBe(0);
      expect(service.getStatus().trackedInFlight).toBe(0);

      // 3. Early client disconnect (unsubscribe)
      const hang$ = new Subject<string>();
      const ctxAbort = createMockHttpContext({
        method: "GET",
        url: "/api/audit/logs",
        traceId: "client-abort",
      });
      const sub = interceptor
        .intercept(ctxAbort.context, { handle: () => hang$.asObservable() })
        .subscribe();
      expect(service.getStatus().totalInFlight).toBe(1);
      sub.unsubscribe();
      expect(service.getStatus().totalInFlight).toBe(0);
      expect(service.getStatus().trackedInFlight).toBe(0);
    });
  });

  describe("diagnostic snapshot ring buffer (cap 20) & zero secret leakage", () => {
    it("caps diagnostic snapshots at 20 entries (FIFO eviction) and includes EventLoopWatchdog summary", () => {
      let tick = Date.parse("2026-12-27T05:00:00.000Z");
      const fakeWatchdog = {
        getSnapshot: () => ({
          status: "degraded",
          p95Ms: 120.5,
          p99Ms: 215.2,
          maxMs: 310.8,
          stallCount: 3,
          recentStallCount: 1,
        }),
      } as unknown as EventLoopWatchdogService;

      const service = new TrafficLaneService(null, fakeWatchdog, {
        clock: () => {
          tick += 1000;
          return new Date(tick);
        },
        uptimeSec: () => 1234.56,
        memoryUsage: () => ({
          rss: 200 * 1024 * 1024,
          heapTotal: 120 * 1024 * 1024,
          heapUsed: 80 * 1024 * 1024,
          external: 10 * 1024 * 1024,
          arrayBuffers: 0,
        }),
      });

      for (let i = 1; i <= 25; i += 1) {
        service.captureDiagnosticsSnapshot(`snap-${i}`, 7);
      }

      const status = service.getStatus();
      expect(status.recentSnapshotsCount).toBe(20);
      expect(status.snapshotRingCapacity).toBe(20);
      expect(status.lastSnapshotAt).not.toBeNull();

      const list = service.getDiagnosticSnapshots();
      expect(list.capacity).toBe(20);
      expect(list.count).toBe(20);
      // Newest first: snap-25 down to snap-6 (snap-1..snap-5 evicted).
      expect(list.items[0].reason).toBe("snap-25");
      expect(list.items[19].reason).toBe("snap-6");
      expect(list.items[0].eventLoop).toEqual({
        status: "degraded",
        p95Ms: 120.5,
        p99Ms: 215.2,
        maxMs: 310.8,
        stallCount: 3,
        recentStallCount: 1,
      });
      expect(list.items[0].memory.heapUsedMb).toBe(80);
      expect(list.items[0].uptimeSec).toBe(1234.56);

      // Defensive clone: mutating returned snapshot must not corrupt ring state.
      list.items[0].reason = "MUTATED";
      expect(service.getDiagnosticSnapshots(1).items[0].reason).toBe("snap-25");
    });

    it("never leaks body secrets, query tokens, JWTs, API keys, or headers into in-flight registry or snapshots", () => {
      const secretJwt =
        "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiJhZG1pbiIsInJvbGUiOiJhZG1pbiJ9.superSecretSig1234567890";
      const secretApiKey = "sk-ant-api03-verySecretKeyValue1234567890abcdef";
      const secretBodyPassword = "TopSecretBodyPassword!998877";
      const secretQueryTicket = "sse_ticket_sensitive_value_99999";

      const service = new TrafficLaneService();
      const interceptor = new TrafficLaneInterceptor(service);
      const pending$ = new Subject<unknown>();

      const ctx = createMockHttpContext({
        method: "POST",
        url: `/api/audit/${secretApiKey}?ticket=${secretQueryTicket}&jwt=${secretJwt}`,
        reqHeaders: {
          authorization: `Bearer ${secretJwt}`,
          "x-request-id": `Bearer ${secretJwt}`,
        },
        user: { id: 99 },
        body: { password: secretBodyPassword, token: secretApiKey },
      });

      const sub = interceptor
        .intercept(ctx.context, { handle: () => pending$.asObservable() })
        .subscribe();

      const inflight = service.getInFlight();
      expect(inflight.items).toHaveLength(1);
      // Verify ONLY the exact allowed metadata keys are stored.
      expect(Object.keys(inflight.items[0]).sort()).toEqual([
        "elapsedMs",
        "isSlow",
        "lane",
        "method",
        "reqId",
        "routePattern",
        "startedAt",
        "userId",
      ]);

      const snapshot = service.captureDiagnosticsSnapshot(
        `hang investigation Authorization: Bearer ${secretJwt} key=${secretApiKey}`,
        99,
      );

      const serialized = JSON.stringify({ inflight, snapshot });
      expect(serialized).not.toContain(secretJwt);
      expect(serialized).not.toContain(secretApiKey);
      expect(serialized).not.toContain(secretBodyPassword);
      expect(serialized).not.toContain(secretQueryTicket);
      expect(inflight.items[0].routePattern).not.toContain("?");
      expect(inflight.items[0].routePattern).toBe("/api/audit/[REDACTED]");

      // Also verify UUID & numeric ID collapsing on sanitizeRoutePattern.
      expect(
        sanitizeRoutePattern(
          "/api/agent/sessions/550e8400-e29b-41d4-a716-446655440000/turns/42?token=abc",
        ),
      ).toBe("/api/agent/sessions/:uuid/turns/:id");

      pending$.complete();
      sub.unsubscribe();
    });
  });

  describe("Prometheus text metrics helper", () => {
    it("renders acf_traffic_lane_inflight and acf_traffic_lane_overflow_total for all 3 lanes", () => {
      const service = new TrafficLaneService(null, null, {
        backgroundDataCap: 1,
      });

      const ctl = service.admitAndTrack({
        reqId: "c1",
        lane: "control",
        method: "GET",
        routePattern: "/api/health",
      });
      const bg1 = service.admitAndTrack({
        reqId: "b1",
        lane: "background_data",
        method: "GET",
        routePattern: "/api/audit",
      });
      const bg2 = service.admitAndTrack({
        reqId: "b2",
        lane: "background_data",
        method: "GET",
        routePattern: "/api/audit",
      });
      expect(bg2.admitted).toBe(false);

      const text = service.renderPrometheusMetrics();
      expect(text).toContain("# TYPE acf_traffic_lane_inflight gauge");
      expect(text).toContain('acf_traffic_lane_inflight{lane="control"} 1');
      expect(text).toContain('acf_traffic_lane_inflight{lane="interactive"} 0');
      expect(text).toContain(
        'acf_traffic_lane_inflight{lane="background_data"} 1',
      );
      expect(text).toContain("# TYPE acf_traffic_lane_overflow_total counter");
      expect(text).toContain(
        'acf_traffic_lane_overflow_total{lane="control"} 0',
      );
      expect(text).toContain(
        'acf_traffic_lane_overflow_total{lane="interactive"} 0',
      );
      expect(text).toContain(
        'acf_traffic_lane_overflow_total{lane="background_data"} 1',
      );

      // Direct helper handles empty input safely with zero baselines.
      const zeroBaseline = renderTrafficLanePrometheusMetrics([]);
      expect(zeroBaseline).toContain(
        'acf_traffic_lane_inflight{lane="control"} 0',
      );
      expect(zeroBaseline).toContain(
        'acf_traffic_lane_overflow_total{lane="background_data"} 0',
      );

      if (ctl.admitted) ctl.finish();
      if (bg1.admitted) bg1.finish();
    });
  });

  describe("TrafficLanesController endpoints & ADMIN-only authz metadata", () => {
    it("enforces JwtAuthGuard + ADMIN-only @Roles with no @WriteGuard or @Public", () => {
      const controllerPath = Reflect.getMetadata(
        PATH_METADATA,
        TrafficLanesController,
      );
      expect(controllerPath).toBe("runtime-ops/traffic-lanes");

      const guards = Reflect.getMetadata(
        GUARDS_METADATA,
        TrafficLanesController,
      );
      expect(guards).toContain(JwtAuthGuard);

      const classRoles = Reflect.getMetadata(ROLES_KEY, TrafficLanesController);
      expect(classRoles).toEqual([UserRole.ADMIN]);

      expect(
        Reflect.getMetadata(IS_PUBLIC_KEY, TrafficLanesController),
      ).toBeUndefined();
      expect(
        Reflect.getMetadata(WRITE_GUARD_KEY, TrafficLanesController),
      ).toBeUndefined();

      const handlerNames = [
        "getStatus",
        "getInFlight",
        "listSnapshots",
        "captureSnapshot",
      ] as const;

      for (const name of handlerNames) {
        const handler = TrafficLanesController.prototype[name];
        expect(Reflect.getMetadata(IS_PUBLIC_KEY, handler)).toBeUndefined();
        expect(Reflect.getMetadata(WRITE_GUARD_KEY, handler)).toBeUndefined();
        expect(Reflect.getMetadata(ROLES_KEY, handler)).toBeUndefined();
      }

      // POST /snapshot must explicitly return HTTP 200 OK.
      const snapshotCode = Reflect.getMetadata(
        HTTP_CODE_METADATA,
        TrafficLanesController.prototype.captureSnapshot,
      );
      expect(snapshotCode).toBe(HttpStatus.OK);
    });

    it("delegates status, inflight, snapshot, and snapshots calls cleanly", () => {
      const service = new TrafficLaneService();
      const controller = new TrafficLanesController(service);
      const adminUser: AuthUser = {
        id: 1,
        username: "admin",
        email: "admin@example.com",
        role: UserRole.ADMIN,
        isActive: true,
      };

      service.trackStart({
        reqId: "req-1",
        lane: "interactive",
        method: "POST",
        routePattern: "/api/agent/sessions",
        userId: 1,
      });

      const status = controller.getStatus();
      expect(status.trackedInFlight).toBe(1);
      expect(status.recentSnapshotsCount).toBe(0);

      const inflight = controller.getInFlight({ minElapsedMs: 0 });
      expect(inflight.items).toHaveLength(1);
      expect(inflight.items[0].reqId).toBe("req-1");

      const snap = controller.captureSnapshot(
        { reason: "operator_check" },
        adminUser,
      );
      expect(snap.reason).toBe("operator_check");
      expect(snap.triggeredByUserId).toBe("1");
      expect(snap.topInFlight).toHaveLength(1);

      const list = controller.listSnapshots({ limit: 10 });
      expect(list.count).toBe(1);
      expect(list.items[0].id).toBe(snap.id);
    });
  });
});
