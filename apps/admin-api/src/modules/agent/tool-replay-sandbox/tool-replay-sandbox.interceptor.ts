import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from "@nestjs/common";
import type { Observable } from "rxjs";

import { TOOL_SANDBOX_MAX_BATCH_SIZE } from "./tool-replay-sandbox.types";
import { scanPrototypePollutionKeys } from "./tool-replay-sandbox.util";

export const TOOL_SANDBOX_RAW_PROTO_KEYS = Symbol(
  "TOOL_SANDBOX_RAW_PROTO_KEYS",
);

export interface ToolSandboxCapturedProtoMetadata {
  single?: string[];
  batchByIndex?: Map<number, string[]>;
}

export interface ToolSandboxRawBodyRequest {
  body?: unknown;
  [TOOL_SANDBOX_RAW_PROTO_KEYS]?: ToolSandboxCapturedProtoMetadata;
}

/**
 * Runs before NestJS's global `ValidationPipe` (which calls `stripProtoKeys`
 * in-place on `req.body`) so Layer 1 hygiene can still detect and explicitly
 * reject `__proto__` / `constructor` / `prototype` keys submitted over HTTP.
 *
 * Strictly read-only inspection of `req.body`; never mutates `req.body` or
 * `Object.prototype`.
 */
@Injectable()
export class ToolSandboxRawBodyInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const req = context.switchToHttp().getRequest<ToolSandboxRawBodyRequest>();
    const body = req?.body;

    if (body && typeof body === "object" && !Array.isArray(body)) {
      const record = body as Record<string, unknown>;
      const meta: ToolSandboxCapturedProtoMetadata = {};

      if (Object.prototype.hasOwnProperty.call(record, "args")) {
        const singleFound = scanPrototypePollutionKeys(record.args, "$.args");
        if (singleFound.length > 0) {
          meta.single = singleFound;
        }
      }

      if (
        Object.prototype.hasOwnProperty.call(record, "calls") &&
        Array.isArray(record.calls)
      ) {
        const map = new Map<number, string[]>();
        const limit = Math.min(
          record.calls.length,
          TOOL_SANDBOX_MAX_BATCH_SIZE,
        );
        for (let i = 0; i < limit; i += 1) {
          const item = record.calls[i];
          if (item && typeof item === "object" && !Array.isArray(item)) {
            const itemObj = item as Record<string, unknown>;
            if (Object.prototype.hasOwnProperty.call(itemObj, "args")) {
              const found = scanPrototypePollutionKeys(itemObj.args, "$.args");
              if (found.length > 0) {
                map.set(i, found);
              }
            }
          }
        }
        if (map.size > 0) {
          meta.batchByIndex = map;
        }
      }

      if (meta.single || meta.batchByIndex) {
        req[TOOL_SANDBOX_RAW_PROTO_KEYS] = meta;
      }
    }

    return next.handle();
  }
}
