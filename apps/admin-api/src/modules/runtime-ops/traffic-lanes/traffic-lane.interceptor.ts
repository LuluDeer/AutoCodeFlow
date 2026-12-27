import {
  CallHandler,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  NestInterceptor,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { Observable, throwError } from "rxjs";
import { catchError, finalize } from "rxjs/operators";
import type { RequestUser } from "../../../common/interfaces/auth-user.interface";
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

/**
 * 流量隔离通道拦截器（可由应用入口按需全局挂载）：
 * - 按路由分类写入 `X-ACF-Traffic-Lane` 响应头；
 * - 登记在途请求元数据并在正常完成、异常抛出或客户端中断时严格释放；
 * - 当 `background_data`（或有上限通道）饱和时写入 `Retry-After` 并返回 `429 Too Many Requests`，
 *   同时保障 `control` 控制面与未饱和的 `interactive` 交互通道不受影响。
 */
@Injectable()
export class TrafficLaneInterceptor implements NestInterceptor {
  constructor(private readonly trafficLanes: TrafficLaneService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== "http") {
      return next.handle();
    }

    const http = context.switchToHttp();
    const req = http.getRequest<TrafficTrackedRequest>();
    const res = http.getResponse<Response>();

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
