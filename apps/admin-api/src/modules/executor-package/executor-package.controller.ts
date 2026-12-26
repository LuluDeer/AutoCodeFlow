import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  ParseUUIDPipe,
  Headers,
  HttpCode,
  HttpStatus,
  UseGuards,
  Res,
  UseInterceptors,
  UploadedFile,
  Logger,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { diskStorage } from "multer";
import { Response } from "express";
import { pipeline } from "stream/promises";
import * as jwt from "jsonwebtoken";
// LANG-ERR-01：用户面 401 走稳定码（前端按用户语言渲染）
import { AppError } from "../../common/errors/app-error";
import { CurrentUser } from "../../common/decorators/current-user.decorator";
import { Public } from "../../common/decorators/public.decorator";
import { SystemConfigService } from "../config/config.service";
import {
  getExecutorSharedToken,
  verifyExecutorToken,
} from "../../common/utils/verify-executor-token.util";
import {
  ApiTags,
  ApiOperation,
  ApiBearerAuth,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiConsumes,
  ApiBody,
  ApiOkResponse,
  ApiCreatedResponse,
} from "@nestjs/swagger";
// ARCH-23 / N-12：响应体类型标注。此前本控制器 11 个 2xx 全部只有 description
// 没有 schema（前端无从生成类型）。用专用响应 DTO——实体无 @ApiProperty 会 emit
// 空壳 schema（PK-15 闸红），且 DTO 顺带**排除 filePath**（服务器绝对路径不进对外契约）。
import {
  ExecutorPackageResponseDto,
  ExecutorPackageListDto,
} from "./dto/executor-package-response.dto";
import { JwtAuthGuard } from "../../common/guards/jwt-auth.guard";
import { RolesGuard } from "../../common/guards/roles.guard";
import { Roles } from "../../common/decorators/roles.decorator";
import { ExecutorPackageService } from "./executor-package.service";
import { PACKAGE_UPLOAD_TMP_DIR } from "./executor-package.service";
import { ExecutorSharedTokenGuard } from "./executor-shared-token.guard";
import { ExecutorService } from "../executor/executor.service";
import { ConfigService } from "@nestjs/config";
import {
  CreateExecutorPackageDto,
  UpdateExecutorPackageDto,
  QueryExecutorPackageDto,
  PushExecutorPackageDto,
} from "./dto/executor-package.dto";
import { ExecutorPackage } from "./executor-package.entity";
import { resolveRollout } from "./rollout.strategy";
import { UserRole } from "../users/entities/user.entity";
import { UsersService } from "../users/users.service";
import { WriteGuard } from "../../common/decorators/write-guard.decorator";
import { ExecutorPushResultDto } from "./dto/executor-package-response.dto";
import {
  checkSessionValidity,
  resolveRefreshTokenLookup,
} from "../auth/session-validity.util";

/**
 * 响应视图：实体暂无 changelog 列，但对外 DTO 已声明该可选字段。控制器在此
 * 补 `changelog: null`，让实际响应 JSON 与 Swagger 契约一致；只做字段映射，
 * 不改动服务层返回的实体（展开为新对象，避免污染共享实例）。
 */
type ExecutorPackageView = ExecutorPackage & { changelog: null };

/**
 * QA10: build a header-safe Content-Disposition value. The filename comes
 * from the uploader's original filename (attacker-controlled on any
 * authenticated upload path) — embedding it raw would let CR/LF split the
 * response header (header injection) or unbalanced quotes break out of the
 * quoted-string. Control characters (incl. CR/LF) are stripped entirely;
 * names that are not plain unquoted ASCII are carried in an RFC 5987
 * filename* parameter (percent-encoded UTF-8) with a sanitized ASCII
 * fallback filename for legacy clients.
 */
export function buildContentDisposition(
  rawFilename: string | null | undefined,
): string {
  const FALLBACK = "download";
  // Strip CR/LF and every other C0/C1 control char (header-injection kill).
  const cleaned = (rawFilename ?? "").replace(/[\x00-\x1f\x7f]/g, "").trim();
  if (!cleaned) {
    return `attachment; filename="${FALLBACK}"`;
  }
  // quoted-string safe: printable ASCII without the quote and backslash
  if (/^[\x20-\x21\x23-\x5b\x5d-\x7e]+$/.test(cleaned)) {
    return `attachment; filename="${cleaned}"`;
  }
  // RFC 5987 attr-char via encodeURIComponent plus the extended set ('()*)
  // that encodeURIComponent leaves bare but RFC 5987 requires to be encoded.
  const encoded = encodeURIComponent(cleaned).replace(
    /['()*]/g,
    (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
  );
  const asciiFallback =
    cleaned
      .replace(/[^\x20-\x21\x23-\x5b\x5d-\x7e]/g, "_")
      .replace(/^_+|_+$/g, "") || FALLBACK;
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

/**
 * L-7（缺 If-None-Match/ETag）：弱比较客户端 `If-None-Match` 中的引用标签
 * 是否命中本端 ETag（写法对齐 registry-pypi O-26）。两边都剥掉可选的
 * `W/` 弱校验器前缀后逐字节比较引号内标签；命中由调用方回 304，省去整包重传。
 */
function etagMatchesIfNoneMatch(headerValue: string, ourEtag: string): boolean {
  const ours = ourEtag.startsWith("W/") ? ourEtag.slice(2) : ourEtag;
  const re = /(W\/)?"([^"]*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(headerValue)) !== null) {
    if (m[2] && `"${m[2]}"` === ours) return true;
  }
  return false;
}

@ApiTags("Executor Package Management")
@ApiBearerAuth("JWT")
// R4 F-1: package management (upload/push/delete/activate) is admin-only.
// Class-level RolesGuard enforces ADMIN for every route; the @Public()
// push-result callback below opts out of JwtAuthGuard (machine token auth)
// and, carrying no @Roles metadata, is also skipped by RolesGuard.
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles(UserRole.ADMIN)
@Controller("executor-packages")
export class ExecutorPackageController {
  private readonly logger = new Logger(ExecutorPackageController.name);

  constructor(
    private readonly svc: ExecutorPackageService,
    private readonly executorService: ExecutorService,
    private readonly configService: ConfigService,
    private readonly systemConfigService: SystemConfigService,
    private readonly usersService: UsersService,
  ) {}

  /** 实体 → 对外视图：仅追加 changelog:null（实体无该列）。 */
  private withChangelog(pkg: ExecutorPackage): ExecutorPackageView {
    return { ...pkg, changelog: null };
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  // R9: diskStorage instead of memoryStorage — a 500 MB upload used to be
  // fully resident in the Node heap (buffer + hash copy). The file lands in
  // PACKAGE_UPLOAD_TMP_DIR (same volume as the final destination, so the
  // service's persist step is an atomic rename) and is streamed for hashing.
  @UseInterceptors(
    FileInterceptor("file", {
      storage: diskStorage({ destination: PACKAGE_UPLOAD_TMP_DIR }),
      limits: { fileSize: 500 * 1024 * 1024 }, // 500 MB
    }),
  )
  @ApiOperation({ summary: "上传执行器包" })
  @ApiConsumes("multipart/form-data")
  @ApiBody({
    description: "执行器包文件与元数据",
    schema: {
      type: "object",
      required: ["name", "version", "file"],
      properties: {
        name: { type: "string", example: "python-runner" },
        version: { type: "string", example: "1.0.0" },
        type: { type: "string", example: "python" },
        platform: { type: "string", example: "linux" },
        description: { type: "string" },
        file: { type: "string", format: "binary" },
      },
    },
  })
  @ApiCreatedResponse({ type: ExecutorPackageResponseDto })
  async create(
    @Body() createDto: CreateExecutorPackageDto,
    @UploadedFile() file: Express.Multer.File,
    @CurrentUser("username") uploadedBy: string,
  ): Promise<ExecutorPackageView> {
    return this.withChangelog(
      await this.svc.create(createDto, file, uploadedBy),
    );
  }

  @Get()
  @ApiOperation({
    description:
      "获取执行器包列表。PLAN-BACKEND-ARCHITECTURE §2.1（加性过渡，与 GET /audit、GET /tasks/executions/all 同款）：新增可选 `cursor` 参数——省略时走既有 OFFSET 分页，响应与之前**逐字节一致**（不含 nextCursor 键）；传入上一页响应的 `nextCursor` 时走 keyset 分页（(createdAt,id) 元组游标，行值比较），并在响应中**追加** `nextCursor`（null = 已到末页）。响应形状保持裸 {items,total} 不变（不换成 paginate 信封——items 被 admin-web 包表与安装向导消费）。本端点排序恒为 createdAt DESC, id DESC，故游标可与全部过滤器（name/type/status/platform）自由组合。非法游标返回 400（VALIDATION_FAILED），不会静默退回第一页。首次进入 keyset 模式请传空值 `?cursor=`。",
    summary: "获取执行器包列表",
  })
  @ApiResponse({
    status: 200,
    description: "包列表",
    type: ExecutorPackageListDto,
  })
  async findAll(@Query() query: QueryExecutorPackageDto): Promise<{
    items: ExecutorPackageView[];
    total: number;
    nextCursor?: string | null;
  }> {
    const result = await this.svc.findAll(query);
    return {
      ...result,
      items: result.items.map((pkg) => this.withChangelog(pkg)),
    };
  }

  @Get("latest")
  @ApiOperation({ summary: "按类型获取最新的 ACTIVE 执行器包" })
  @ApiQuery({
    name: "type",
    required: true,
    description: "执行器包类型",
  })
  @ApiQuery({
    name: "platform",
    required: false,
    description: "平台（可选）",
  })
  @ApiResponse({
    status: 200,
    description: "最新包信息（无匹配时为 null）",
    type: ExecutorPackageResponseDto,
  })
  async findLatest(
    @Query("type") type: string,
    @Query("platform") platform?: string,
  ): Promise<ExecutorPackageView | null> {
    const pkg = await this.svc.findLatest(type, platform);
    return pkg ? this.withChangelog(pkg) : null;
  }

  // R5: POST /executor-packages/install-token removed — it generated an
  // opaque token with no consumer anywhere in the repo (the install wizard
  // uses GET /executors/install-cmd since R4). It will return together with
  // a real install.sh flow, if ever implemented.

  @Get(":id")
  @ApiOperation({ summary: "获取执行器包详情" })
  @ApiParam({ name: "id", description: "包 ID" })
  @ApiResponse({
    status: 200,
    description: "包详情",
    type: ExecutorPackageResponseDto,
  })
  @ApiResponse({ status: 404, description: "包不存在" })
  async findOne(
    @Param("id", ParseUUIDPipe) id: string,
  ): Promise<ExecutorPackageView> {
    return this.withChangelog(await this.svc.findOne(id));
  }

  @Patch(":id")
  @ApiOperation({ summary: "更新执行器包信息" })
  @ApiParam({ name: "id", description: "包 ID" })
  @ApiResponse({
    status: 200,
    description: "更新成功",
    type: ExecutorPackageResponseDto,
  })
  @ApiResponse({ status: 404, description: "包不存在" })
  async update(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() updateDto: UpdateExecutorPackageDto,
  ): Promise<ExecutorPackageView> {
    return this.withChangelog(await this.svc.update(id, updateDto));
  }

  @Delete(":id")
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: "删除执行器包" })
  @ApiParam({ name: "id", description: "包 ID" })
  @ApiResponse({ status: 204, description: "删除成功" })
  @ApiResponse({ status: 404, description: "包不存在" })
  remove(@Param("id", ParseUUIDPipe) id: string): Promise<void> {
    return this.svc.remove(id);
  }

  @Public()
  // Reset inherited ADMIN roles: machine callers have no req.user.
  // Access is gated by the shared token or the inlined admin-JWT check below.
  @Roles()
  @Get(":id/download")
  @ApiOperation({
    description:
      "接受执行器共享令牌，或属于当前启用管理员的未撤销 access JWT（role=ADMIN、账户启用、会话版本匹配、sid 对应会话未吊销）。JWT 通道与 jwt.strategy 共用同一份会话有效性判定；登出、改密、停用、降权或单会话吊销后立即失效。",
    summary: "下载执行器包文件",
  })
  @ApiParam({ name: "id", description: "包 ID" })
  @ApiOkResponse({
    description: "包二进制内容（Res 直传）",
    content: {
      "application/octet-stream": {
        schema: { type: "string", format: "binary" },
      },
    },
  })
  @ApiResponse({
    status: 401,
    description: "执行器令牌无效，或 access JWT 非管理员/已失效",
  })
  @ApiResponse({ status: 404, description: "包或文件不存在" })
  @ApiOkResponse({
    description: "包二进制内容（Res 直传）",
    content: {
      "application/octet-stream": {
        schema: { type: "string", format: "binary" },
      },
    },
  })
  async download(
    @Param("id", ParseUUIDPipe) id: string,
    @Res() res: Response,
    @Headers("authorization") authHeader?: string,
    @Headers("if-none-match") ifNoneMatch?: string,
  ): Promise<void> {
    let authorized = false;
    try {
      await verifyExecutorToken(
        authHeader,
        this.configService,
        this.systemConfigService,
      );
      authorized = true;
    } catch {
      // Fall back to the management access JWT.
    }

    // Management channel: restore the class-level ADMIN semantics and the
    // jwt.strategy.validate() state checks inline — @Public()/@Roles() opt this
    // route out of both guards. A signed access token is not enough: role,
    // isActive and sessionVersion are re-read from the DB, and (R37 F-C2) the
    // access token's sid must still map to a non-revoked refresh_tokens row,
    // so logout / password change / disable / demotion / revokeSession revoke
    // access immediately. The machine shared-token channel above is untouched.
    if (!authorized && authHeader?.startsWith("Bearer ")) {
      try {
        const payload = jwt.verify(
          authHeader.slice("Bearer ".length),
          this.configService.get<string>("jwt.secret"),
          { ignoreExpiration: false },
        ) as
          { type?: string; sub?: number; ver?: number; sid?: string } | string;
        if (
          typeof payload === "object" &&
          payload.type === "access" &&
          typeof payload.sub === "number"
        ) {
          const sub = payload.sub;
          const user = await this.usersService.findByIdOrNull(sub);
          if (user && user.role === UserRole.ADMIN) {
            // 与 jwt.strategy.validate 共用同一份判定（isActive → ver → sid
            // 对应的 refresh 行未吊销）；无 sid / 无 ver 的存量令牌保持兼容。
            const failure = await checkSessionValidity(
              { sub, type: payload.type, sid: payload.sid, ver: payload.ver },
              user,
              resolveRefreshTokenLookup(this.usersService),
            );
            if (failure === null) authorized = true;
          }
        }
      } catch {
        // Both credential channels failed (bad signature, expired token, or a
        // lookup error) — fail closed with the same stable 401 below.
      }
    }
    if (!authorized) {
      throw new AppError("EXECUTOR_PACKAGE_DOWNLOAD_UNAUTHORIZED");
    }

    // R9: stream the file to the client instead of readFileSync-ing it into
    // one Buffer. Headers/auth/404 semantics unchanged (Content-Length comes
    // from the on-disk stat, filename/type from the stored row).
    const { stream, fileSize, pkg } = await this.svc.openPackageFile(id);
    // L-7: 内容寻址强校验器——存储的 SHA-256 即文件内容指纹。客户端带
    // If-None-Match 复用上回 ETag 仍命中时回 304 Not Modified，不再拉流
    // （对齐 registry-pypi O-26 的条件请求语义）。存量行若缺 checksum 则
    // 不发 ETag，自然走全量下载。命中 304 前必须销毁已打开的读流，避免 fd 泄漏。
    const etag = pkg.checksum ? `"sha256-${pkg.checksum}"` : undefined;
    if (etag) {
      res.setHeader("ETag", etag);
      if (ifNoneMatch && etagMatchesIfNoneMatch(ifNoneMatch, etag)) {
        stream.destroy();
        res.status(304).end();
        return;
      }
    }
    // QA10: the stored originalFilename is user-controlled — sanitize the
    // header value (CR/LF/quote stripping, RFC 5987 for non-ASCII names).
    res.setHeader(
      "Content-Disposition",
      buildContentDisposition(
        pkg.originalFilename ?? pkg.filename ?? `${pkg.name}-${pkg.version}`,
      ),
    );
    res.setHeader("Content-Type", pkg.mimeType ?? "application/octet-stream");
    res.setHeader("Content-Length", fileSize);
    try {
      await pipeline(stream, res);
    } catch (err: unknown) {
      // Headers are already sent at this point; surface the abort in logs
      // instead of leaking a stack trace through the response.
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `Download stream for package ${pkg.id} ended with error: ${msg}`,
      );
    }
  }

  @Patch(":id/deprecate")
  @ApiOperation({ summary: "弃用执行器包" })
  @ApiParam({ name: "id", description: "包 ID" })
  @ApiOkResponse({ type: ExecutorPackageResponseDto })
  async deprecate(
    @Param("id", ParseUUIDPipe) id: string,
  ): Promise<ExecutorPackageView> {
    return this.withChangelog(await this.svc.deprecate(id));
  }

  @Patch(":id/activate")
  @ApiOperation({ summary: "激活执行器包" })
  @ApiParam({ name: "id", description: "包 ID" })
  @ApiOkResponse({ type: ExecutorPackageResponseDto })
  async activate(
    @Param("id", ParseUUIDPipe) id: string,
  ): Promise<ExecutorPackageView> {
    return this.withChangelog(await this.svc.activate(id));
  }

  /**
   * Callback endpoint called by executor-node after download to report result.
   * This endpoint does not require JWT auth (executor-node has no user login),
   * but requires shared token for machine-to-machine verification.
   * WIKI-PKG-GUARD: the shared-token check lives in the method-level
   * ExecutorSharedTokenGuard below (it delegates to the same
   * verify-executor-token.util, so acceptance semantics and 401 responses are
   * byte-for-byte identical to the former inline call in this handler).
   *
   * R4 F-1: @Public() bypasses JwtAuthGuard. The class-level @Roles(ADMIN)
   * would otherwise be inherited by the global RolesGuard and reject the
   * machine caller (no req.user), so this route carries an empty @Roles()
   * override — the ExecutorSharedTokenGuard remains the only gate
   * (machine-to-machine semantics kept).
   */
  @Public()
  // Empty @Roles() resets the class-level ADMIN requirement for this
  // machine-to-machine callback; access is gated by the shared token guard.
  @Roles()
  @UseGuards(ExecutorSharedTokenGuard)
  @WriteGuard("executor-package", {
    scope: "token",
    reason: "执行器持共享令牌（ExecutorSharedTokenGuard）上报部署结果",
  })
  @Post("push-result")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "执行器包推送结果回调（由 executor-node 调用）" })
  @ApiBody({
    schema: {
      type: "object",
      required: ["packageId", "executorId", "status"],
      properties: {
        packageId: { type: "string" },
        executorId: { type: "string" },
        status: { type: "string", enum: ["downloaded", "failed"] },
        version: { type: "string" },
        error: { type: "string" },
      },
    },
  })
  @ApiOkResponse({
    description: "结果入账回执 {ok:true}",
    schema: {
      type: "object",
      properties: { ok: { type: "boolean", enum: [true] } },
      required: ["ok"],
    },
  })
  @ApiOkResponse({
    description: "结果入账回执 {ok:true}",
    schema: {
      type: "object",
      properties: { ok: { type: "boolean", enum: [true] } },
      required: ["ok"],
    },
  })
  async pushResult(
    @Body("packageId") packageId: string,
    @Body("executorId") executorId: string,
    @Body("status") status: "downloaded" | "failed",
    @Body("version") version?: string,
    @Body("error") error?: string,
  ): Promise<{ ok: boolean }> {
    this.logger.log(
      `Push result: package=${packageId} executor=${executorId} status=${status}${
        error ? ` error=${error}` : ""
      }`,
    );
    // Persist push history to package.pushHistory
    // A-8（执行器域审计 P3）：读改写竞态修复——追加历史下沉到服务的
    // appendPushHistory：事务内 FOR UPDATE 重读最新行再追加写回，多执行器
    // 并发回调不再互相覆盖（旧 findOne→拼数组→整行 save 的链路里，两个并发
    // 回调各自基于陈旧快照 save，后写者把先写者的记录整条抹掉）。
    try {
      await this.svc.appendPushHistory(packageId, {
        executorId,
        status,
        version,
        error,
      });
    } catch (e: unknown) {
      this.logger.warn(
        `Failed to persist push history: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
    return { ok: true };
  }

  @Post(":id/push")
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: "将执行器包推送到调度节点" })
  @ApiParam({ name: "id", description: "包 ID" })
  @ApiBody({
    description: "推送目标（为空 = 推送到全部在线执行器）",
    schema: {
      type: "object",
      properties: {
        executorIds: {
          type: "array",
          items: { type: "string" },
          description: "目标执行器 ID 列表，为空 = 全部",
        },
        strategy: {
          type: "string",
          enum: ["ring", "percent"],
          description:
            "灰度策略：ring=按批次环，percent=按百分比；缺省=全量推送",
        },
        ring: {
          type: "string",
          enum: ["canary", "1", "10", "50", "100"],
          description: "ring 策略批次环（strategy=ring 时生效）",
        },
        percent: {
          type: "integer",
          minimum: 1,
          maximum: 100,
          description: "percent 策略目标百分比（strategy=percent 时生效）",
        },
      },
    },
  })
  @ApiOkResponse({ type: [ExecutorPushResultDto] })
  @ApiOkResponse({
    type: [ExecutorPushResultDto],
    description: "逐台结果（queued/success/error）",
  })
  @ApiOkResponse({
    type: [ExecutorPushResultDto],
    description: "逐台结果（queued/success/error）",
  })
  async push(
    @Param("id", ParseUUIDPipe) id: string,
    @Body() body: PushExecutorPackageDto,
  ): Promise<
    { executorId: string; address: string; success: boolean; error?: string }[]
  > {
    // A-9（执行器域审计 P3）：push 场景专用目标查询（findPushTargets）——
    // 空 executorIds = 全部 ONLINE 全量分页扫描，不再经 findAll() 的列表投影
    //（take=500 最新行、含离线行）：在线机队 > 500 时老机器被静默漏推。
    const executors = await this.executorService.findPushTargets(
      body?.executorIds,
    );
    const sharedToken =
      (await getExecutorSharedToken(
        this.configService,
        this.systemConfigService,
      )) ?? undefined;
    // W43-F：灰度策略归一化（缺省 = 旧全量推送；非法 ring/percent 抛 400）。
    // 审计 E-P2-S3：executorIds 现经 PushExecutorPackageDto 校验（v4 UUID × ≤100）。
    // body 可能为空（单测直接调用 push(id)），故可选链。
    const rollout = resolveRollout(body ?? {});
    return this.svc.pushToExecutors(
      id,
      body?.executorIds,
      executors,
      sharedToken,
      rollout,
    );
  }
}
