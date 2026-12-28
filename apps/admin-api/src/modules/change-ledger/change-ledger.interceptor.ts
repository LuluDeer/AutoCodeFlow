import {
  CallHandler,
  ExecutionContext,
  Injectable,
  Logger,
  NestInterceptor,
} from "@nestjs/common";
import { Observable, tap } from "rxjs";

import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { ChangeLedgerService } from "./change-ledger.service";

/**
 * W4-9：变更账本自动采集拦截器。
 *
 * 在 `ChangeLedgerModule` 内以 `APP_INTERCEPTOR` 注册——lead 只需在
 * `app.module.ts` imports 本模块即生效，不改任何业务模块 providers。
 *
 * 采集面（仅以下写路由，其余路由 0 开销直通）：
 *  - 知识库：`POST /kb-docs`（创建）、`PATCH /kb-docs/:id`（更新）；
 *  - 系统配置：`PUT /config`（单条 upsert）、`POST /config/batch`（批量 upsert）、
 *    `DELETE /config/:key`（删除，记为 update）。
 *
 * 时序：handler 前读 before 快照；handler 成功后读 after 快照并写账本；
 * 失败请求不记；采集异常只 `logger.warn`，绝不拖垮主请求。
 * `/change-ledger` 自身路径跳过，避免把回滚接口的写入重复记成普通 update。
 *
 * 注入面刻意收窄：只依赖本模块 `ChangeLedgerService`（同模块，无跨模块循环），
 * 快照读取经 service 公开只读方法，不直连外部业务仓储。
 */
interface TargetMatch {
  kind: "kb" | "config";
  kbAssetId?: string;
  configKeys: string[];
  action: "create" | "update";
}

@Injectable()
export class ChangeLedgerInterceptor implements NestInterceptor {
  private readonly logger = new Logger("ChangeLedgerInterceptor");

  constructor(private readonly ledger: ChangeLedgerService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const req = http.getRequest<
      {
        method?: string;
        path?: string;
        params?: Record<string, string>;
        body?: unknown;
        user?: AuthUser;
      } & Request
    >();
    if (!req || typeof req.path !== "string") return next.handle();

    const target = this.match(req.method ?? "", req.path, req.params, req.body);
    if (!target) return next.handle();

    // handler 前读取 before 快照（闭包留存，成功后与 after 一起入账本）。
    const beforePromise = this.readBefore(target);

    return next.handle().pipe(
      tap({
        next: (response) => {
          void this.collect(req, target, beforePromise, response).catch(
            (err: unknown) => this.warn(err),
          );
        },
        error: () => {
          // 失败请求不记账本。
        },
      }),
    );
  }

  private match(
    method: string,
    path: string,
    params: Record<string, string> | undefined,
    body: unknown,
  ): TargetMatch | null {
    if (path.startsWith("/change-ledger")) return null;
    const segments = path
      .replace(/^\/api/, "")
      .split("/")
      .filter(Boolean);

    if (segments[0] === "kb-docs") {
      if (method === "POST" && segments.length === 1) {
        return { kind: "kb", configKeys: [], action: "create" };
      }
      if (method === "PATCH" && segments.length === 2) {
        return {
          kind: "kb",
          kbAssetId: params?.id,
          configKeys: [],
          action: "update",
        };
      }
      return null;
    }

    if (segments[0] === "config") {
      const bodyObj = (body ?? {}) as Record<string, unknown>;
      if (method === "PUT" && segments.length === 1) {
        const key = typeof bodyObj.key === "string" ? bodyObj.key : null;
        return key
          ? { kind: "config", configKeys: [key], action: "update" }
          : null;
      }
      if (method === "POST" && segments[1] === "batch") {
        const items = Array.isArray(body) ? body : [];
        const keys = items
          .map((item) => (item as Record<string, unknown>)?.key)
          .filter((k): k is string => typeof k === "string");
        return keys.length
          ? { kind: "config", configKeys: keys, action: "update" }
          : null;
      }
      if (method === "DELETE" && segments.length === 2) {
        const key = params?.key;
        return key
          ? { kind: "config", configKeys: [key], action: "update" }
          : null;
      }
    }
    return null;
  }

  private async readBefore(
    target: TargetMatch,
  ): Promise<
    Record<string, unknown> | Map<string, Record<string, unknown> | null>
  > {
    if (target.kind === "kb") {
      if (target.action === "create") return {};
      return target.kbAssetId
        ? ((await this.ledger.readKbDocSnapshot(target.kbAssetId)) ?? {})
        : {};
    }
    const beforeMap = new Map<string, Record<string, unknown> | null>();
    for (const key of target.configKeys) {
      beforeMap.set(key, await this.ledger.readConfigSnapshot(key));
    }
    return beforeMap;
  }

  private async collect(
    req: { user?: AuthUser },
    target: TargetMatch,
    beforePromise: Promise<
      Record<string, unknown> | Map<string, Record<string, unknown> | null>
    >,
    response: unknown,
  ): Promise<void> {
    const actorId = req.user?.id ?? null;
    const before = await beforePromise;

    if (target.kind === "kb") {
      const after =
        target.action === "create"
          ? await this.readKbAfter(response)
          : target.kbAssetId
            ? await this.ledger.readKbDocSnapshot(target.kbAssetId)
            : null;
      await this.ledger.recordChange({
        assetType: "kb_article",
        assetId: target.kbAssetId ?? this.responseId(response) ?? "",
        action: target.action,
        before: before as Record<string, unknown> | null,
        after,
        actorId,
      });
      return;
    }

    const beforeMap = before as Map<string, Record<string, unknown> | null>;
    for (const key of target.configKeys) {
      const after = await this.ledger.readConfigSnapshot(key);
      await this.ledger.recordChange({
        assetType: "system_config",
        assetId: key,
        action: "update",
        before: beforeMap.get(key) ?? null,
        after,
        actorId,
      });
    }
  }

  private async readKbAfter(
    response: unknown,
  ): Promise<Record<string, unknown> | null> {
    const id = this.responseId(response);
    return id ? this.ledger.readKbDocSnapshot(id) : null;
  }

  private responseId(response: unknown): string | null {
    if (response && typeof response === "object" && "id" in response) {
      const id = (response as Record<string, unknown>).id;
      return typeof id === "string" ? id : null;
    }
    return null;
  }

  private warn(err: unknown): void {
    this.logger.warn(
      `change-ledger 自动采集失败（不影响主请求）: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
  }
}
