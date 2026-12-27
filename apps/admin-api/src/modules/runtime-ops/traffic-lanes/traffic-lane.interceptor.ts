import {
  CallHandler,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  NestInterceptor,
  Optional,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import type { Request, Response } from "express";
import { Observable, throwError } from "rxjs";
import { catchError, finalize } from "rxjs/operators";
import { SKIP_TIMEOUT_KEY } from "../../../common/decorators/skip-timeout.decorator";
import type { RequestUser } from "../../../common/interfaces/auth-user.interface";
import {
  isSsePath,
  SSE_CONTENT_TYPE,
} from "../../../common/utils/sse-compression.util";
import { TrafficLaneService } from "./traffic-lane.service";
import {
  RETRY_AFTER_HEADER,
  TRAFFIC_LANE_HEADER,
  type AdmitAndTrackAdmittedResult,
  type AdmitAndTrackResult,
  type AdmitAndTrackShedResult,
} from "./traffic-lane.types";
import {
  extractRawPathname,
  normalizeHttpMethod,
  resolveExpressRoutePattern,
} from "./traffic-lane.util";

type TrafficTrackedRequest = Request & {
  traceId?: string;
  user?: RequestUser | { id?: number | string; userId?: number | string };
};

function extractRequestId(req: TrafficTrackedRequest): string | undefined {
  if (typeof req.traceId === "string" && req.traceId.length > 0) {
    return req.traceId;
  }
  const xReqId = req.headers?.["x-request-id"];
  if (typeof xReqId === "string" && xReqId.length > 0) {
    return xReqId;
  }
  const xTraceId = req.headers?.["x-trace-id"];
  if (typeof xTraceId === "string" && xTraceId.length > 0) {
    return xTraceId;
  }
  return undefined;
}

function extractUserId(req: TrafficTrackedRequest): string | number | null {
  const user = req.user;
  if (!user || typeof user !== "object") return null;
  if (
    "id" in user &&
    (typeof user.id === "number" || typeof user.id === "string")
  ) {
    return user.id;
  }
  if (
    "userId" in user &&
    (typeof user.userId === "number" || typeof user.userId === "string")
  ) {
    return user.userId;
  }
  return null;
}

function isShedAdmission(
  result: AdmitAndTrackResult,
): result is AdmitAndTrackShedResult {
  return result.admitted === false;
}

function isAdmittedAdmission(
  result: AdmitAndTrackResult,
): result is AdmitAndTrackAdmittedResult {
  return result.admitted === true;
}

function safeSetHeader(res: Response, name: string, value: string): void {
  if (res && !res.headersSent && typeof res.setHeader === "function") {
    res.setHeader(name, value);
  }
}

function hasSseAcceptHeader(req: TrafficTrackedRequest | undefined): boolean {
  const accept: unknown = req?.headers?.accept;
  if (typeof accept === "string") {
    return accept.toLowerCase().includes(SSE_CONTENT_TYPE);
  }
  if (Array.isArray(accept)) {
    return accept.some(
      (value: unknown) =>
        typeof value === "string" &&
        value.toLowerCase().includes(SSE_CONTENT_TYPE),
    );
  }
  return false;
}

/**
 * 流量隔离通道拦截器（可由应用入口按需全局挂载）：
 * - 对长连接 / SSE / `@SkipTimeout()` 路由直接旁路，避免长驻流占满有限并发配额；
 * - 按路由分类写入 `X-ACF-Traffic-Lane` 响应头；
 * - 登记在途请求元数据并在正常完成、异常抛出或客户端中断时严格释放；
 * - 当 `background_data`（或有上限通道）饱和时写入 `Retry-After` 并返回 `429 Too Many Requests`，
 *   同时保障 `control` 控制面与未饱和的 `interactive` 交互通道不受影响。
 */
@Injectable()
export class TrafficLaneInterceptor implements NestInterceptor {
  constructor(
    private readonly trafficLanes: TrafficLaneService,
    @Optional() private readonly reflector?: Reflector,
  ) {}

  private shouldBypassPermit(
    context: ExecutionContext,
    req: TrafficTrackedRequest | undefined,
  ): boolean {
    const targets: Array<object | ((...args: unknown[]) => unknown)> = [];
    if (typeof context.getHandler === "function") {
      const handler = context.getHandler();
      if (
        handler &&
        (typeof handler === "function" || typeof handler === "object")
      ) {
        targets.push(handler);
      }
    }
    if (typeof context.getClass === "function") {
      const targetClass = context.getClass();
      if (
        targetClass &&
        (typeof targetClass === "function" || typeof targetClass === "object")
      ) {
        targets.push(targetClass);
      }
    }

    if (targets.length > 0) {
      const skipTimeout = this.reflector
        ? Boolean(
            this.reflector.getAllAndOverride<boolean>(
              SKIP_TIMEOUT_KEY,
              targets as Parameters<Reflector["getAllAndOverride"]>[1],
            ),
          )
        : targets.some((target) =>
            Boolean(Reflect.getMetadata(SKIP_TIMEOUT_KEY, target)),
          );
      if (skipTimeout) {
        return true;
      }
    }

    if (req && isSsePath(req)) {
      return true;
    }

    if (hasSseAcceptHeader(req)) {
      return true;
    }

    return false;
  }

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== "http") {
      return next.handle();
    }

    const http = context.switchToHttp();
    const req = http.getRequest<TrafficTrackedRequest>();
    const res = http.getResponse<Response>();

    if (this.shouldBypassPermit(context, req)) {
      return next.handle();
    }

    const method = normalizeHttpMethod(req?.method);
    const rawPathname = req ? extractRawPathname(req) : "/";
    const routePattern = req ? resolveExpressRoutePattern(req) : "/unmatched";
    const lane = this.trafficLanes.classify(method, rawPathname);

    safeSetHeader(res, TRAFFIC_LANE_HEADER, lane);

    const admission = this.trafficLanes.admitAndTrack({
      reqId: req ? extractRequestId(req) : undefined,
      lane,
      method,
      routePattern,
      userId: req ? extractUserId(req) : null,
    });

    if (isShedAdmission(admission) || !isAdmittedAdmission(admission)) {
      const retryAfterSeconds = isShedAdmission(admission)
        ? admission.retryAfterSeconds
        : 2;
      safeSetHeader(res, RETRY_AFTER_HEADER, String(retryAfterSeconds));
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          errorCode: "TRAFFIC_LANE_SATURATED",
          message: `Traffic lane "${lane}" is saturated (${admission.activeInFlight}/${admission.cap}). Please retry after ${retryAfterSeconds}s.`,
          lane,
          activeInFlight: admission.activeInFlight,
          cap: admission.cap,
          retryAfterSeconds,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    let stream$: Observable<unknown>;
    try {
      stream$ = next.handle();
    } catch (err) {
      admission.finish(true);
      throw err;
    }

    return stream$.pipe(
      catchError((err: unknown) => {
        admission.finish(true);
        return throwError(() => err);
      }),
      finalize(() => {
        admission.finish(false);
      }),
    );
  }
}
