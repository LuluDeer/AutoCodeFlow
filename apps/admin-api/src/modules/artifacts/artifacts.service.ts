import {
  BadRequestException,
  Injectable,
  Logger,
  Optional,
} from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import {
  And,
  ILike,
  In,
  IsNull,
  LessThanOrEqual,
  MoreThanOrEqual,
  Not,
  Repository,
  type EntityManager,
  type FindOperator,
  type FindOptionsWhere,
} from "typeorm";
import { ConfigService } from "@nestjs/config";
import { isUUID } from "class-validator";
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import {
  TaskExecution,
  ExecutionArtifact,
  readBroadcastTargetIds,
} from "../task/entities/task-execution.entity";
// ARTIFACTS-INDEX-46: 产物元数据索引表（GET /artifacts 查询面）。
import { ExecutionArtifactRow } from "./entities/execution-artifact.entity";
// 分页信封（仓库惯例：paginate + PageQueryDto，见 pagination.dto 头注）。
import { paginate } from "../../common/dto/pagination.dto";
import { SystemConfigService } from "../config/config.service";
import { ExecutorService } from "../executor/executor.service";
import { verifyExecutorToken } from "../../common/utils/verify-executor-token.util";
// LANG-ERR-01: 用户可见报错改为稳定错误码（文案由前端按用户语言渲染）。
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import {
  ARTIFACT_EXTENSION_FILTERS,
  getArtifactRootDir,
  isArtifactPathWithin,
  isArtifactTmpName,
  MAX_ARTIFACT_COUNT,
  MAX_ARTIFACT_SIZE_BYTES,
  SAFE_ARTIFACT_NAME_RE,
} from "./artifacts.constants";
// P2-1: 同一 execId 的计数预检→写入串行化（实现外提，控制本文件体量）。
import {
  ArtifactUploadLock,
  artifactUploadLockKey,
} from "./artifact-upload-lock";
// P2-2: 单次 open(fd) 读取快照（size / sha256 / 流同源），根治按路径多次访问的 TOCTOU。
import { openArtifactSnapshot } from "./artifact-open-snapshot";
// NETOPT-3⑤ 同款先例：ILIKE 的 `_`/`%` 一律转义按字面量匹配（与 audit/users/project 共用工具）。
import { escapeLikePattern } from "../audit/audit.service";
// GCO §5：产物读面复用既有任务属主 + 项目角色底座，不新造归属列/权限体系。
import {
  isApiKeyUser,
  type ApiKeyUser,
  type AuthUser,
} from "../../common/interfaces/auth-user.interface";
import { UserRole } from "../users/entities/user.entity";
import { Task, TaskStatus } from "../task/entities/task.entity";
import { ProjectAccessService } from "../project/project-access.service";
import { Project } from "../project/project.entity";
import {
  ProjectMember,
  PROJECT_ROLE_RANK,
  isProjectRole,
} from "../project/entities/project-member.entity";
import {
  ARTIFACT_PREVIEW_DEFAULT_MAX_BYTES,
  ArtifactPreviewResponseDto,
} from "./dto/artifact-preview.dto";

/**
 * 读面主体投影。ADMIN 恒全量（viewer.isAdmin 短路）；role=user 只见
 * ownerUserId=自己 或 自己具 editor+ 的项目成员行，且 task.ownerUserId 非空。
 */
export type ArtifactViewer = Pick<AuthUser, "id" | "role"> & {
  username?: string;
  isAdmin?: boolean;
};

/**
 * C1：读面主体还可能是 API Key（AUTH-03：只有 userId、没有 id）。
 * 所有读入口统一经 viewerUserId 归一（API Key → userId，JWT → id）；
 * 非 ADMIN 主体缺可用用户 ID 时 fail-closed（403），绝不把 undefined
 * 交给 TypeORM（where 里 undefined 会被忽略 → 查全表）。
 */
export type ArtifactReadViewer = ArtifactViewer | ApiKeyUser;

/** 扩展名 → MIME（下载/预览与 desk 会话产物列表共用同一映射，避免两份漂移）。 */
export const CONTENT_TYPE_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".csv": "text/csv",
  ".tsv": "text/tab-separated-values",
  ".json": "application/json",
  ".txt": "text/plain",
  ".log": "text/plain",
  ".md": "text/markdown",
  ".html": "text/html",
  ".pdf": "application/pdf",
  ".zip": "application/zip",
  ".xml": "application/xml",
  ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

@Injectable()
export class ArtifactsService {
  private readonly logger = new Logger(ArtifactsService.name);

  /**
   * P2-1：同一 execId 的「**权威**计数预检 → rename」串行化（**进程内**）。
   * P2-2：进程内锁只解决同进程并发；跨副本的互斥由
   * `withUploadQuotaLock`（PG 会话级 advisory lock）负责，两层叠加。
   * P2（本轮）：tmp 写入已移到这两层锁之外，锁内只保留 readdir + rename，
   * 避免一次 100MB 写盘独占 1 条 PG 池连接（见 writeArtifact）。
   */
  private readonly uploadLock = new ArtifactUploadLock();

  /** P2-2：生产环境缺跨实例锁 provider 时只 error 一次（避免刷屏），随后每次 fail-closed。 */
  private missingQuotaLockWarned = false;

  constructor(
    @InjectRepository(TaskExecution)
    private readonly execRepo: Repository<TaskExecution>,
    // ARTIFACTS-INDEX-46: 索引表读侧（GET /artifacts）。@Optional——既有单测
    // 装配未提供时回退 null，listArtifactRows 抛 501 风格降级（见方法注释）。
    @Optional()
    @InjectRepository(ExecutionArtifactRow)
    private readonly artifactIndexRepo: Repository<ExecutionArtifactRow> | null,
    private readonly configService: ConfigService,
    private readonly systemConfigService: SystemConfigService,
    private readonly executorService: ExecutorService,
  ) {}

  /**
   * 解析并守卫 `<ARTIFACT_ROOT_DIR>/<execId>/<name>`：
   *  - execId 必须是 UUID；name 必须匹配裸文件名安全字符集（无路径分隔符 / 前导点）；
   *  - path.basename(name) === name 且拼接结果仍在 execId 目录内（纵深防御路径穿越）。
   * 任一不满足抛 BadRequest（400），绝不落到磁盘。
   */
  resolveArtifactPath(execId: string, name: string): string {
    if (!isUUID(execId)) {
      throw new AppError(ErrorCode.ARTIFACT_EXECUTION_ID_INVALID);
    }
    if (!SAFE_ARTIFACT_NAME_RE.test(name) || path.basename(name) !== name) {
      throw new AppError(ErrorCode.ARTIFACT_NAME_INVALID);
    }
    const base = path.join(getArtifactRootDir(), execId);
    // 纵深防御判定抽成纯函数（isArtifactPathWithin，见 artifacts.constants.ts）——
    // 原实现里那一项 `full !== path.join(base, name)` **恒为假**（同一个表达式），
    // 是"看起来在防、其实永不触发"的死守卫；抽出来后可以直接对 `..` / `.`
    // 这类畸形名做单测，不必依赖上面那条正则是否被放宽。
    if (!isArtifactPathWithin(base, name)) {
      throw new AppError(ErrorCode.ARTIFACT_PATH_INVALID);
    }
    return path.join(base, name);
  }

  /**
   * 目录内文件数上限预检；excludeName = 重传同名不占新名额。
   *
   * P2（本轮）：`.name.tmp-*` 临时文件不计入配额。正式产物名由
   * `SAFE_ARTIFACT_NAME_RE` 约束必须以字母/数字开头，永远不可能带前导点，
   * 故这类条目只可能是未完成上传的 tmp（详见 ARTIFACT_TMP_NAME_RE 注释）。
   * 同一判据同时用于锁外快速预检和锁内权威检查——快速预检只是省掉「目录已满
   * 还白写 100MB tmp」的浪费，**最终判据永远是持锁后的这一次**。
   *
   * P3（Round 255）：新增 `failClosed`（默认 false = 锁外快速预检的 best-effort
   * 语义）。锁内权威检查传 true：`readdirSync` 的非 `BadRequestException`
   * 异常（EACCES/EPERM/EIO 等权限/IO 故障）必须原样抛出（→ 500），不能让配额
   * 保护静默失效（旧实现一律吞掉后照常 rename）。业务上的满额拒绝仍是
   * `BadRequestException`（AppError 按状态码挂到该原型），两种模式都照常抛。
   */
  private assertWithinCountCap(
    execId: string,
    excludeName?: string,
    failClosed = false,
  ): void {
    const dir = path.join(getArtifactRootDir(), execId);
    try {
      if (fs.existsSync(dir)) {
        const n = fs
          .readdirSync(dir)
          .filter(
            (entry) => entry !== excludeName && !isArtifactTmpName(entry),
          ).length;
        if (n >= MAX_ARTIFACT_COUNT) {
          throw new AppError(ErrorCode.ARTIFACT_COUNT_LIMIT_REACHED, {
            max: MAX_ARTIFACT_COUNT,
          });
        }
      }
    } catch (err) {
      if (err instanceof BadRequestException) throw err;
      // 锁外快速预检（failClosed=false）：readdir 失败（竞态删除等）不阻断，
      // 落盘阶段自然处理——这里只是省流量的优化，不是配额判据。
      // 锁内权威检查（failClosed=true）：权限/IO 故障下宁可 500 也不能放行，
      // 否则「配额保护」在故障期间静默退化为无保护。原样抛出，保留 errno/code。
      if (failClosed) throw err;
    }
  }

  /**
   * 落盘一个产物文件（buffer 已在内存，multer memoryStorage 已限 100MB）。
   *
   * 锁范围（P2 运营风险：降低上传对 DB 连接池的占用）：
   *  - **锁外**：路径/大小/sha 校验、mkdir、writeFile(tmp)，以及一次只读快速预检；
   *  - **锁内**（进程内锁 → PG advisory lock）：只做权威的 assertWithinCountCap +
   *    rename(tmp, full)。
   * rename 是元数据操作，advisory lock 独占池连接的时间从「一次最多 100MB 的
   * 写盘」降为「一次 readdir + 一次 rename」，高并发上传不再长期挤占普通 API 的
   * DB 连接池。
   *
   * 并发语义不变：同一 execId 的「读目录 → 发布」仍被两层锁严格串行，后到者的
   * 权威预检必然看见先到者已 rename 的文件；重传同名计数时排除自身（manifest
   * key 不变，不占新名额）。
   */
  async saveArtifact(
    execId: string,
    name: string,
    buf: Buffer,
    declaredSha256?: string,
  ): Promise<ExecutionArtifact> {
    return this.writeArtifact(execId, name, buf, declaredSha256);
  }

  /**
   * P2-2：跨实例互斥「权威计数预检 + rename」。
   *
   * 复用 SystemConfigService 的 `withAdvisoryLock`（PG 会话级
   * `pg_advisory_lock`，key 经 FNV 哈希；拿锁失败 fail-closed，绝不退化成
   * 无锁 RMW）。key = `artifacts.upload.<execId>`：只按 execId 分域，不同执行
   * 的上传互不排队；同一执行无论落在哪个副本都争同一把锁。
   *
   * 为什么锁内只剩「readdir + rename」：配额判据是「目录内文件数」，只有
   * 「读目录 → 发布」原子段互斥才能让后到者的 readdir 看见先到者已 rename 的
   * 文件；而 tmp 写入（可能 100MB）与这判据无关，放到锁外可以避免写盘期间
   * 独占 1 条 PG 池连接。锁内回调只做一次 readdirSync + 一次 rename，不使用
   * `read` 读面。
   *
   * 连接成本：`withAdvisoryLock` 每次独占 1 条池连接直到回调结束（见该方法
   * 注释），改造后按「并发上传数 × rename 时长」占用连接，而非 × 写盘时长；
   * 执行器侧单次回调的上传并发上限为 4（ARTIFACT_UPLOAD_CONCURRENCY），不同
   * execId 之间不互相阻塞。
   *
   * 降级边界：只有 **app.nodeEnv === "test"**（或测试替身未提供该配置）的构造
   * 替身（只有 `findOne`、没有 `withAdvisoryLock`）允许退化为仅进程内锁——否则
   * 会把「跨实例配额锁没接上」静默降级成单机锁，多副本下重新出现 21 个产物。
   * 生产/开发环境缺该方法一律 fail-closed（500），并在首次命中时 error 一次，
   * 避免 DI 换实现后保护静默消失。生产 Nest 注入的真实 provider 恒有该方法
   * （ArtifactsModule 引入 SystemConfigModule）。
   */
  private async withUploadQuotaLock<T>(
    execId: string,
    run: () => Promise<T>,
  ): Promise<T> {
    const locker = this.systemConfigService as
      | { withAdvisoryLock?: SystemConfigService["withAdvisoryLock"] }
      | null
      | undefined;
    if (typeof locker?.withAdvisoryLock !== "function") {
      const nodeEnv = this.configService.get<string>("app.nodeEnv");
      // 单测替身常只实现 get(...) => undefined；此时按测试态处理（显式注入的
      // ConfigService 缺失值不可能是生产装配——生产 configuration.ts 必有默认值）。
      if (nodeEnv !== undefined && nodeEnv !== "test") {
        if (!this.missingQuotaLockWarned) {
          this.missingQuotaLockWarned = true;
          this.logger.error(
            "ArtifactsService: SystemConfigService.withAdvisoryLock unavailable — refusing artifact writes (cross-instance quota lock is required outside tests)",
          );
        }
        throw new Error(
          "产物服务缺少跨实例配额锁（SystemConfigService.withAdvisoryLock 未装配），已拒绝在无锁状态下落盘产物",
        );
      }
      return run();
    }
    return locker.withAdvisoryLock(artifactUploadLockKey(execId), () => run());
  }

  /**
   * 若提供 declaredSha256 且与实际不符 → BadRequest。
   *
   * 执行顺序（P2 运营风险：昂贵写盘移出跨实例锁）：
   *  1. **锁外**：路径/大小/sha 校验、只读快速预检、mkdir、writeFile(tmp)；
   *  2. **锁内**（进程内锁 → advisory lock）：权威 assertWithinCountCap
   *     （failClosed=true：非 BadRequest 的 readdir 异常原样抛出）+ rename(tmp, full)
   *     （原子发布）；
   *  3. 失败清理：任意失败 unlink(tmp)；rename 成功后失败 unlink(full)。
   *
   * 快速预检只是「目录已满时别白写 100MB tmp」的优化，**不能作为最终判据**：
   * 它不在锁内，两个副本可能同时看到 19；真正的配额决定永远是持锁后的第二次
   * assertWithinCountCap（此时先到者已 rename，后到者必然看到 20）。
   */
  private async writeArtifact(
    execId: string,
    name: string,
    buf: Buffer,
    declaredSha256?: string,
  ): Promise<ExecutionArtifact> {
    const full = this.resolveArtifactPath(execId, name);
    if (buf.length > MAX_ARTIFACT_SIZE_BYTES) {
      throw new AppError(ErrorCode.ARTIFACT_TOO_LARGE);
    }

    const sha256 = crypto.createHash("sha256").update(buf).digest("hex");
    if (declaredSha256 && declaredSha256.toLowerCase() !== sha256) {
      throw new AppError(ErrorCode.ARTIFACT_SHA256_MISMATCH);
    }

    // 锁外只读快速预检（best-effort，failClosed 默认 false）：满额时提前拒绝，
    // 避免白写整个 tmp；readdir 的偶发失败不阻断（真正的判据在锁内）。
    this.assertWithinCountCap(execId, name);

    const dir = path.dirname(full);
    await fs.promises.mkdir(dir, { recursive: true });
    const tmp = path.join(
      dir,
      `.${name}.tmp-${crypto.randomBytes(6).toString("hex")}`,
    );
    // 临时文件生命周期：writeFile 半途失败留下 tmp 半截文件，rename 失败同理；
    // 更要命的是发布后的登记失败时，已 publish 的文件没有任何 DB 行指向它——
    // 保留期清理只扫有行的目录，扫不到这个孤儿。三条路径统一收干净再抛原始
    // 异常（对齐 ai-media/sop-media.save 与 external-agent-bypass.atomicWrite）。
    // 另：崩溃/挂死遗留的 tmp 由 ArtifactsRetentionService 每日按 mtime 清理。
    let published = false;
    try {
      // 昂贵写盘在锁外：此时尚未申请 advisory lock，不占用任何 PG 池连接。
      await fs.promises.writeFile(tmp, buf);

      await this.uploadLock.runExclusive(execId, () =>
        this.withUploadQuotaLock(execId, async () => {
          // 锁内只做两件事：权威判据 + 原子发布。
          // 权威判据：持锁后重新读目录，必须看见先到者已 rename 的文件。
          // P3：failClosed=true——权限/IO 故障必须 500（原样抛出），不能把
          // 「读不到目录」当成「目录没满」放行。
          this.assertWithinCountCap(execId, name, true);
          // 原子发布：下载端只可能看到完整文件
          await fs.promises.rename(tmp, full);
          published = true;
        }),
      );

      this.logger.log(
        `FEAT-05: stored artifact ${execId}/${name} (${buf.length} bytes, sha256=${sha256.slice(0, 12)}…)`,
      );
      return { name, size: buf.length, sha256 };
    } catch (err) {
      // tmp 可能已随 rename 消失、或从未落盘；清理失败不得覆盖原始异常。
      try {
        await fs.promises.unlink(tmp);
      } catch {
        /* noop */
      }
      if (published) {
        try {
          await fs.promises.unlink(full);
        } catch {
          /* noop */
        }
      }
      throw err;
    }
  }

  /** 打开产物用于流式下载。缺文件 → NotFound。
   *  E-P2-P6：同时计算实际字节 sha256 返回，由下载路由写入 X-SHA256 响应头，
   *  供安装/消费侧解压前做完整性核对。
   *
   *  P2-2：整段改为**单次 open(fd)** 快照（见 artifact-open-snapshot.ts）——
   *  旧实现按路径 existsSync → statSync → hashFile → createReadStream 访问四次，
   *  期间被 rename 覆盖时 size/hash/流可能来自不同版本。现在三者同源于一个 fd，
   *  Content-Length 与 X-SHA256 描述的必然就是客户端收到的那份字节。 */
  async openArtifact(
    execId: string,
    name: string,
  ): Promise<{
    stream: fs.ReadStream;
    fileSize: number;
    contentType: string;
    sha256: string;
  }> {
    const full = this.resolveArtifactPath(execId, name);
    const ext = path.extname(name).toLowerCase();
    const { stream, fileSize, sha256 } = await openArtifactSnapshot(
      full,
      this.logger,
    );
    return {
      stream,
      fileSize,
      contentType: CONTENT_TYPE_BY_EXT[ext] ?? "application/octet-stream",
      sha256,
    };
  }

  /**
   * 有界读取产物开头用于预览：只用 fs.promises.open/read 读至多 maxBytes 字节，
   * 绝不整文件入内存。文本类（text/*、application/json、xml）按 UTF-8 解码返回
   * content；图片/二进制 content 恒 null。size 是磁盘完整字节数，truncated=true
   * 表示读取被 maxBytes 截断。
   */
  async previewArtifact(
    execId: string,
    name: string,
    maxBytes: number = ARTIFACT_PREVIEW_DEFAULT_MAX_BYTES,
  ): Promise<ArtifactPreviewResponseDto> {
    const full = this.resolveArtifactPath(execId, name);
    let stat: fs.Stats;
    try {
      stat = await fs.promises.stat(full);
    } catch {
      throw new AppError(ErrorCode.ARTIFACT_NOT_FOUND);
    }
    const ext = path.extname(name).toLowerCase();
    const mimeType = CONTENT_TYPE_BY_EXT[ext] ?? "application/octet-stream";
    const kind: "text" | "image" | "binary" = mimeType.startsWith("image/")
      ? "image"
      : mimeType.startsWith("text/") ||
          mimeType === "application/json" ||
          mimeType === "application/xml"
        ? "text"
        : "binary";

    const cap =
      Number.isFinite(maxBytes) && maxBytes > 0
        ? Math.trunc(maxBytes)
        : ARTIFACT_PREVIEW_DEFAULT_MAX_BYTES;
    const toRead = Math.min(cap, stat.size);
    let content: string | null = null;
    if (toRead > 0 && kind === "text") {
      const handle = await fs.promises.open(full, "r");
      try {
        const buffer = Buffer.allocUnsafe(toRead);
        const { bytesRead } = await handle.read(buffer, 0, toRead, 0);
        // 用 bytesRead 切片：句柄读到文件尾可能少于请求字节数。
        // 再回退到完整 UTF-8 字符边界：maxBytes 落在多字节字符中间时，
        // toString 会产生 U+FFFD 替换符（3 字节），使预览反而超过上限，
        // 也可能让前端渲染出乱码方块。丢弃尾部残字节是正确语义。
        const read = buffer.subarray(0, bytesRead);
        // 回退到完整 UTF-8 字符边界：**一次**解码后从首个替换符处截断。
        // 旧实现从尾部逐字节 `subarray + toString` 试解码（O(n²)）：256 KiB
        // 非法 UTF-8 实测阻塞事件循环 ~38s，单个预览请求即可把 API 打成
        // 不可用。语义不变（候选串含 U+FFFD 即从第一个替换符前截断），
        // 复杂度降为 O(n)。
        const decoded = read.toString("utf8");
        const firstInvalid = decoded.indexOf("\uFFFD");
        content =
          firstInvalid === -1 ? decoded : decoded.slice(0, firstInvalid);
      } finally {
        await handle.close();
      }
    }
    return {
      name,
      mimeType,
      size: stat.size,
      truncated: stat.size > toRead,
      kind,
      content,
    };
  }

  /** 读取执行行的产物清单（供列表端点；role=user 先过归属校验）。 */
  async getManifest(
    execId: string,
    viewer?: ArtifactReadViewer,
  ): Promise<ExecutionArtifact[]> {
    const exec = await this.assertArtifactReadable(execId, viewer);
    return exec.artifacts ?? [];
  }

  private isAdminViewer(viewer?: ArtifactReadViewer): boolean {
    if (!viewer || !("role" in viewer)) return false;
    return viewer.isAdmin === true || viewer.role === UserRole.ADMIN;
  }

  /**
   * C1/AUTH-03：读面主体唯一归一入口。按判别字段分流：API Key 只认 userId；
   * JWT 仍以 id 为准（兼容既有投影：id 为 undefined 时回落 userId）。
   * 返回 undefined = 无可用数值 ID，由调用方 fail-closed，绝不传进 where。
   */
  private viewerUserId(viewer: ArtifactReadViewer): number | undefined {
    const rawId: unknown = isApiKeyUser(viewer)
      ? viewer.userId
      : (viewer.id ?? (viewer as { userId?: unknown }).userId);
    if (rawId == null) return undefined;
    const id = Number(rawId);
    return Number.isFinite(id) ? id : undefined;
  }

  /** 复用既有 ProjectAccessService.hasProjectRole，不在产物模块复制角色判据。 */
  private projectAccessOf(manager: EntityManager): ProjectAccessService {
    return new ProjectAccessService(
      manager.getRepository(ProjectMember),
      undefined,
      manager.getRepository(Project),
    );
  }

  /** 从既有 project_members 行筛出 viewer 具 editor+ 的项目（成员查询失败按非成员）。 */
  private async editorProjectIds(
    manager: EntityManager,
    viewerId: number,
  ): Promise<string[]> {
    // 一次查询拿全量成员行，rank 过滤纯内存完成。旧实现对每个项目再发一次
    // hasProjectRole→repo.findOne（N+1）；列表页每翻一页都要重复付这笔查询。
    const rows = await manager.getRepository(ProjectMember).find({
      select: { projectId: true, role: true },
      where: { userId: viewerId },
    });
    // 先按首次出现的行定角色（与旧 `new Set(projectIds)` + findOne 的取值一致），
    // 再用与 hasProjectRole 相同的 rank 判据筛出 editor+，避免脏重复行放大权限。
    const roleByProject = new Map<string, ProjectMember["role"]>();
    for (const row of rows) {
      if (!roleByProject.has(row.projectId)) {
        roleByProject.set(row.projectId, row.role);
      }
    }
    const result: string[] = [];
    for (const [projectId, role] of roleByProject) {
      if (
        isProjectRole(role) &&
        PROJECT_ROLE_RANK[role] >= PROJECT_ROLE_RANK.editor
      ) {
        result.push(projectId);
      }
    }
    return result;
  }

  /** 角色=user 可见的 taskId 集合：本人属主 ∪ editor+ 项目中有属主的任务。 */
  private async visibleTaskIds(
    manager: EntityManager,
    viewerId: number,
    mineOnly: boolean,
  ): Promise<string[]> {
    const taskRepo = manager.getRepository(Task);
    const owned = await taskRepo.find({
      select: { id: true },
      where: { ownerUserId: viewerId, status: Not(TaskStatus.DELETED) },
    });
    const ownedIds = owned.map((row) => row.id);
    if (mineOnly) return ownedIds;

    const projects = await this.editorProjectIds(manager, viewerId);
    if (projects.length === 0) return ownedIds;
    const shared = await taskRepo.find({
      select: { id: true },
      where: {
        ownerUserId: Not(IsNull()),
        projectId: In(projects),
        // @DeleteDateColumn 只挡 deletedAt 非空；失败中间态
        // status=deleted 且 deletedAt 为空的行必须在这里挡掉。
        status: Not(TaskStatus.DELETED),
      },
    });
    return [...new Set([...ownedIds, ...shared.map((row) => row.id)])];
  }

  /** mine=true / owner=me 只收窄到「属主=我」，不扩大服务端归属范围。 */
  private isMineOnly(query: { mine?: boolean; owner?: string }): boolean {
    return query.mine === true || query.owner === "me";
  }

  /**
   * GCO §5：按 execId 反查执行行的 taskId → tasks.ownerUserId/projectId，
   * 与 listArtifactRows 同口径校验。无主任务恒 403；ADMIN 与旧的无主体进程内
   * 调用保持全量（controller 三个读端点恒传已认证主体）。
   * P2-3/C1：主体经 viewerUserId 归一（API Key → userId，JWT → id）；
   * 两者皆缺即 fail-closed（403），不再把 undefined 交给 TypeORM 换成 500。
   */
  async assertArtifactReadable(
    execId: string,
    viewer?: ArtifactReadViewer,
  ): Promise<TaskExecution> {
    if (!isUUID(execId)) {
      throw new AppError(ErrorCode.ARTIFACT_EXECUTION_ID_INVALID);
    }
    const exec = await this.execRepo.findOne({ where: { id: execId } });
    if (!exec) throw new AppError(ErrorCode.TASK_EXECUTION_NOT_FOUND);
    if (!viewer || this.isAdminViewer(viewer)) return exec;

    const viewerId = this.viewerUserId(viewer);
    if (viewerId == null) throw new AppError(ErrorCode.TASK_NOT_OWNER);

    const manager = this.execRepo.manager;
    if (!manager || !exec.taskId) throw new AppError(ErrorCode.TASK_NOT_OWNER);
    // 显式 Not(DELETED)：与 visibleTaskIds 同口径，deletedAt 为空的失败中间态
    // 也不能成为产物可读入口（ADMIN 已在上方短路，不涉及权限放宽）。
    const task = await manager.getRepository(Task).findOne({
      where: { id: exec.taskId, status: Not(TaskStatus.DELETED) },
    });
    if (!task || task.ownerUserId == null) {
      throw new AppError(ErrorCode.TASK_NOT_OWNER);
    }
    if (task.ownerUserId === viewerId) return exec;
    if (
      task.projectId &&
      (await this.projectAccessOf(manager).hasProjectRole(
        viewerId,
        task.projectId,
        "editor",
      ))
    ) {
      return exec;
    }
    throw new AppError(ErrorCode.TASK_NOT_OWNER);
  }

  /**
   * ARTIFACTS-INDEX-46（部署模型评审 §4.6）：按应用/任务维度索引查询产物
   * （GET /artifacts?applicationId=&taskId=&page=），读 execution_artifacts
   * 新表——jsonb 清单「全表扫执行行再解数组」不可查询的痛点由本面承接。
   *
   * ## 过渡期语义（如实返回空，刻意不回落）
   *
   * 本表自迁移 1790000000065 起、随终态回调双轨写积累；**存量执行**（迁移前
   * 终态化、清单只在 jsonb 里）没有新表行——本端点对它们**如实返回空**，不做
   * jsonb 回落（回落=全表扫解数组，正是本索引要消灭的形态；且存量行的
   * applicationId 需按任务快照回溯猜测，与 1790000000055/0061「不猜映射」
   * 先例冲突）。按执行的既有清单端点 GET /tasks/executions/:execId/artifacts
   * 继续读 jsonb，存量执行在该面完整可见——两面各答各的问题，不重叠。
   *
   * @param query 过滤：applicationId / taskId / q（文件名关键字）/ from / to
   *   （createdAt 闭区间）/ ext（扩展名白名单），均可选，都不传=全量分页 + 分页。
   * @returns paginate() 信封（仓库惯例 6 键：list/items/total/page/pageSize/totalPages）；
   *   `total` 是**过滤后**的总行数（findAndCount 的 count 与行集同一份 where）。
   */
  async listArtifactRows(
    query: {
      applicationId?: string;
      taskId?: string;
      q?: string;
      from?: string;
      to?: string;
      ext?: string;
      mine?: boolean;
      owner?: "me";
      page: number;
      pageSize: number;
    },
    viewer?: ArtifactReadViewer,
  ) {
    // C1：先归一主体并在入口 fail-closed。ADMIN 可免用户 ID 做全量；其余
    // 任何主体（包括 viewer 缺席的调用）拿不到数值用户 ID 一律 403——
    // TypeORM 会忽略 where 中的 undefined，绝不能让它进入全表查询。
    const mineOnly = this.isMineOnly(query);
    const adminViewer = this.isAdminViewer(viewer);
    const viewerId = viewer ? this.viewerUserId(viewer) : undefined;
    if ((mineOnly || !adminViewer) && viewerId == null) {
      throw new AppError(ErrorCode.TASK_NOT_OWNER);
    }

    // 参数校验与仓库惯例对齐：非 UUID 形状的过滤值 400（VALIDATION_FAILED，
    // 与 keyset-cursor invalidKeysetCursor 同款判据强度——宁可 400 也不带病查询）。
    if (query.applicationId !== undefined && !isUUID(query.applicationId)) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "applicationId 必须是 UUID",
      });
    }
    if (query.taskId !== undefined && !isUUID(query.taskId)) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "taskId 必须是 UUID",
      });
    }
    if (query.owner !== undefined && query.owner !== "me") {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "owner 仅接受 me（不接受他人 userId）",
      });
    }
    if (!this.artifactIndexRepo) {
      // 单测装配降级（生产 ArtifactsModule 恒提供）——诚实报错优于静默空列表。
      throw new AppError(ErrorCode.INTERNAL_ERROR, {
        detail: "execution_artifacts repository not available",
      });
    }

    // q：文件名关键字。trim 后空串 = 未传（避免生成 `%%` 全匹配的无效 where）；
    // 截断 100 字符防超长 needle 直达 PG；`_`/`%` 经 escapeLikePattern 按字面量处理。
    const keyword = query.q?.trim().slice(0, 100) || undefined;

    // ext：白名单后缀匹配。DTO @IsIn 已兜非法值，service 再判一次纵深防御；
    // 白名单内只有 [a-z0-9]，后缀 ILIKE 不带通配符注入面（大小写不敏感，
    // 文件名原样入库故 REPORT.PNG 也要被 ext=png 命中）。
    const ext = query.ext?.trim().toLowerCase() || undefined;
    if (
      ext &&
      !ARTIFACT_EXTENSION_FILTERS.includes(
        ext as (typeof ARTIFACT_EXTENSION_FILTERS)[number],
      )
    ) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "ext 不在扩展名白名单内",
      });
    }

    // from/to：createdAt 闭区间。DTO @IsISO8601 已兜非法格式，service 再解析一次
    // 守卫 NaN；from>to 同样 400（VALIDATION_FAILED），不带病查询。
    let fromDate: Date | null = null;
    let toDate: Date | null = null;
    if (query.from) {
      fromDate = new Date(query.from);
      if (Number.isNaN(fromDate.getTime())) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: "from 不是合法的 ISO-8601 时间",
        });
      }
    }
    if (query.to) {
      toDate = new Date(query.to);
      if (Number.isNaN(toDate.getTime())) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: "to 不是合法的 ISO-8601 时间",
        });
      }
    }
    if (fromDate && toDate && fromDate.getTime() > toDate.getTime()) {
      throw new AppError(ErrorCode.VALIDATION_FAILED, {
        detail: "from 不能晚于 to",
      });
    }

    const where: FindOptionsWhere<ExecutionArtifactRow> = {};
    if (query.applicationId) where.applicationId = query.applicationId;
    if (query.taskId) where.taskId = query.taskId;

    // 同一列上的多个谓词用 And() 合取（q 模糊 + ext 后缀可同时生效）。
    const namePredicates: FindOperator<string>[] = [];
    if (keyword) namePredicates.push(ILike(`%${escapeLikePattern(keyword)}%`));
    // ext 经上方 toLowerCase() 归一；产物文件名允许大写且原样入库（RE 含 A-Z），
    // 故后缀谓词必须用 ILike（大小写不敏感），否则 REPORT.PNG / SCREENSHOT.PNG 被静默漏掉。
    if (ext) namePredicates.push(ILike(`%.${ext}`));
    if (namePredicates.length === 1) where.name = namePredicates[0];
    else if (namePredicates.length > 1) where.name = And(...namePredicates);

    const timePredicates: FindOperator<Date>[] = [];
    if (fromDate) timePredicates.push(MoreThanOrEqual(fromDate));
    if (toDate) timePredicates.push(LessThanOrEqual(toDate));
    if (timePredicates.length === 1) where.createdAt = timePredicates[0];
    else if (timePredicates.length > 1)
      where.createdAt = And(...timePredicates);

    // GCO §5：归属过滤一律下推到 findAndCount 的 SQL where（count 与 items
    // 共用同一份 where）。C1：谓词只取入口归一后的数值 viewerId（API Key 的
    // userId / JWT 的 id），不再直接读 viewer.id。ADMIN 短路，mine/owner=me
    // 对 ADMIN 同样收窄到属主=我。
    if (mineOnly || !adminViewer) {
      if (viewerId == null) throw new AppError(ErrorCode.TASK_NOT_OWNER);
      const manager = this.execRepo.manager;
      const allowed = manager
        ? await this.visibleTaskIds(manager, viewerId, mineOnly)
        : [];
      const scoped = query.taskId
        ? allowed.filter((id) => id === query.taskId)
        : allowed;
      where.taskId = In(scoped);
    }

    // 排序跟随主过滤维度，使 ORDER BY 能直接命中复合索引：
    //   taskId 过滤 → (taskId, createdAt DESC, id DESC)
    //   applicationId 过滤 → (applicationId, createdAt DESC, id DESC)
    // 无维度过滤时保持历史 (createdAt DESC, id DESC)，不改既有分页语义。
    const order = query.taskId
      ? ({
          taskId: "ASC",
          createdAt: "DESC",
          id: "DESC",
        } as const)
      : query.applicationId
        ? ({
            applicationId: "ASC",
            createdAt: "DESC",
            id: "DESC",
          } as const)
        : ({ createdAt: "DESC", id: "DESC" } as const);

    const [rows, total] = await this.artifactIndexRepo.findAndCount({
      where,
      order,
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    });
    return paginate(rows, total, query.page, query.pageSize);
  }

  /**
   * correctness #3 根治（阶段 ⑤）：广播上传鉴权**最多试几个目标**。
   *
   * 为什么必须有上限：广播执行行没有 `executorAddress`（扇出 N 台，地址只能落
   * 一个），唯一还能证明「这台执行器属于本次广播」的办法是拿它带来的令牌逐个
   * 目标行比对（`validateExecutorToken` = 一次查库 + 一次 bcrypt，实测
   * `bcrypt.compare(cost 12)` ≈ 187ms）。不设上限就会有两条真实故障：
   *   ① **请求路径被拖死**：一次"令牌不对"的上传会放大成 N×187ms 的 CPU/线程池
   *      占用（见 api-perf 审计 C1 的同款论证），而 `MAX_RUNNING_EXECUTION_IDS`
   *      允许的单次广播扇出上限是 10000；
   *   ② 攻击面：任何人拿一个**错**令牌打上传端点即可让服务端做满 N 次 bcrypt。
   *
   * 取 16 —— 与 `ExecutorService.MAX_CALLBACK_SECRET_CANDIDATES` 同一个量级
   * （那处也是「按候选行逐个 bcrypt，靠候选数上限控成本」）。超限时**不猜**：
   * fail-closed 403 + 明确的 `reason`，行为与修复前一致（此前广播行一律 403），
   * 所以不是回归，而是"闸门开了一部分 + 剩余部分如实报错"。
   */
  private static readonly BROADCAST_UPLOAD_AUTH_MAX_TARGETS = 16;

  /**
   * SEC-1 迁移开关：`EXECUTOR_ARTIFACT_ALLOW_SHARED_TOKEN`（默认 **false**）。
   *
   * 为什么需要它：共享令牌是**全机队单一密钥**、不携带"我是哪台执行器"的身份，
   * 默认必须拒绝它授权产物上传（见 verifyUploadAuth 头注）；但它确实还在极老 /
   * 手工配置的部署里承担上传凭据，故留一个**显式、默认关闭、每次放行都记 warn**
   * 的过渡开关，而不是让升级方直接黑屏。
   *
   * 走 `ConfigService`（本仓惯例：运行时读配置不直读 `process.env`，ARCH-27）。
   * 该键未在 `configuration.ts` 注册，`ConfigService` 会按 Nest 的 process.env
   * 兜底读取同名环境变量（与本仓 `LOG_PARTITION_ENABLED` / `LOG_RETENTION_DAYS`
   * 同款用法），因此运维置环境变量即可生效，无需改代码。
   */
  private sharedTokenUploadAllowed(): boolean {
    const raw = this.configService.get<string | boolean>(
      "EXECUTOR_ARTIFACT_ALLOW_SHARED_TOKEN",
    );
    if (raw === true) return true;
    return typeof raw === "string" && raw.trim().toLowerCase() === "true";
  }

  /**
   * 校验产物上传凭据（机器对机器）。
   *
   * ## SEC-1：共享令牌不得授权产物上传（默认，破坏性修复）
   *
   * 旧实现的顺序是「先试共享令牌，命中即 `return exec`」，而 `exec` 只按**路径
   * 参数**查出。共享令牌是全机队单一密钥、**不携带任何执行器身份**，于是持它者
   * 只需知道 execId（UUID，出现在回调载荷 / 管理台 URL / 日志里）就能：
   *   · 往**别人执行**的产物目录写入任意文件（产物可下载、可被部署消费 ⇒
   *     等于替换他人交付物）；
   *   · 用 `MAX_ARTIFACT_COUNT` 把别人的产物目录灌满，让合法执行器后续上传失败。
   * 同体系的 `execution-callback.controller` 早已明令「共享令牌不得跨执行器确认
   * 回调」，产物上传是当时漏掉的那处——这里补齐。
   *
   * 影响面已核实：node / python 执行器上传走的都是 `getCurrentToken()` 的
   * per-executor 动态令牌（见 `apps/executor-node/src/admin-client.ts`），共享
   * 令牌只出现在极老 / 手工配置的部署里。
   *
   * ## 两条凭据渠道
   *  1) 共享令牌（`verifyExecutorToken`，读 DB 轮转值 / env 兜底）
   *     → **默认拒绝**（403 `ARTIFACT_UPLOAD_REQUIRES_EXECUTOR_TOKEN`）；仅当
   *       `EXECUTOR_ARTIFACT_ALLOW_SHARED_TOKEN=true` 时保留旧行为，且每次
   *       `logger.warn`（避免它悄悄变成永久形态）。
   *  2) 每执行器动态令牌（`validateTokenByAddressAnyRow`，与该执行行的
   *     `executorAddress` 绑定）→ 行身份闸，判定强度与改动前完全一致。
   *
   * ⚠️ 不能只把上面的 `return exec` 删掉就收工：`validateTokenByAddressAnyRow`
   * 内部**仍带共享令牌兜底**（executor.service：per-executor 优先、共享兜底），
   * 于是共享令牌会从第二条渠道把口子原样开回来。本方法靠「共享令牌已在前一支
   * 判出」来阻断它：走到渠道 2 的令牌**必然不等于**共享令牌，其内部兜底因此恒
   * 不命中（`timingSafeEqual` 长度或字节不同）。把兜底留在 executor.service 是
   * 刻意的（回调等调用方仍依赖它），此处只保证**本端点**不吃它。
   *
   * 命中前必须先确认执行行存在（NotFound）；否则 401（凭据无效）/ 403（新码）。
   * 返回执行行，供后续 sha 一致性校验与审计使用。
   */
  async verifyUploadAuth(
    execId: string,
    authHeader: string | undefined,
  ): Promise<TaskExecution> {
    if (!isUUID(execId)) {
      throw new AppError(ErrorCode.EXECUTOR_CREDENTIAL_INVALID);
    }
    const exec = await this.execRepo.findOne({ where: { id: execId } });
    if (!exec) {
      throw new AppError(ErrorCode.TASK_EXECUTION_NOT_FOUND);
    }
    const token = authHeader?.startsWith("Bearer ")
      ? authHeader.slice("Bearer ".length)
      : authHeader;

    // ── 渠道 1：共享令牌 ──────────────────────────────────────────────
    let sharedTokenMatched = false;
    try {
      await verifyExecutorToken(
        authHeader,
        this.configService,
        this.systemConfigService,
      );
      sharedTokenMatched = true;
    } catch {
      // 不是共享令牌（或部署未配置共享令牌）→ 继续试 per-executor 动态令牌。
      // 这里刻意吞掉异常：`verifyExecutorToken` 的两种失败（令牌无效 /
      // 未配置）在本端点都只意味着"该走渠道 2"，对外文案由下面的分支决定。
    }

    if (sharedTokenMatched) {
      if (this.sharedTokenUploadAllowed()) {
        // 兼容模式：保留旧行为，但**每次**都喊出来——它允许任一持共享令牌者
        // 向任意 execId 的产物目录写入，是已知的跨执行器写权限。
        this.logger.warn(
          `SEC-1 兼容模式（EXECUTOR_ARTIFACT_ALLOW_SHARED_TOKEN=true）：共享令牌被接受用于执行 ${execId} 的产物上传。` +
            `该行为允许任一持共享令牌者向**他人**执行的产物目录写入/灌满；请把执行器升级到携带 per-executor 令牌的版本后关闭本开关。`,
        );
        return exec;
      }
      // 刻意不区分 execId 是谁的：共享令牌不携带身份，所以"自己的执行"也拒
      // （谁能用共享令牌，谁就能用它喂任意 execId —— 放行"自己"等于放行全部）。
      throw new AppError(ErrorCode.ARTIFACT_UPLOAD_REQUIRES_EXECUTOR_TOKEN, {
        execId,
        // 两种触发场景共用本码，但下一步动作必须分别说清（见 catalog 文案）。
        reason: "shared_token",
        nextStep:
          "请把执行器升级到会携带 per-executor 动态令牌的版本（getCurrentToken）；迁移期可临时置 EXECUTOR_ARTIFACT_ALLOW_SHARED_TOKEN=true 恢复旧行为",
      });
    }

    // ── 渠道 2：每执行器动态令牌（行身份闸）────────────────────────────
    if (!token) {
      // 完全没带凭据：与"带了但校验失败"同档（401，既有行为不变）。
      throw new AppError(ErrorCode.EXECUTOR_CREDENTIAL_INVALID);
    }
    if (!exec.executorAddress) {
      // ── 渠道 2-b：**广播执行行**按目标集合鉴权（correctness #3 根治阶段 ⑤）──
      //
      // 广播行的 `executorAddress` 恒为空（一个执行行的地址只能落一个值，而
      // 扇出目标是 N 台）⇒ 修复前它落到下面的 `executor_address_unbound`
      // 分支，**恒 403**：广播任务永远无法上传产物（执行器侧静默失败，产物
      // 丢失）。迁移 1790000000202 起扇出目标落在 `broadcastTargetIds`
      // （`executors.id` 数组），于是可以回答「这台执行器的令牌是不是本次广播
      // 的目标之一」：
      //
      //   逐个目标调 `validateExecutorToken(targetId, token)`（per-executor
      //   哈希比对，命中即**这台执行器就是目标**）⇒ 放行；一个都不命中 ⇒ 403。
      //
      // 为什么不是"按地址校验任一行"（渠道 2 的 `validateTokenByAddressAnyRow`）：
      // 广播行没有地址可给，而且**给了也不安全**——地址是执行器自报的，同址多行
      // 并存（ADR-017 §5）时按地址校验只能证明"某台在该地址的机器"，不能证明
      // "它是本次广播的目标"。目标集合是**服务端落库的事实**，判定强度更高。
      //
      // 为什么命中就直接 `return exec`（不做额外的 sha 校验前置）：
      // `saveArtifact(execId, …)` 的其余校验（文件名白名单、大小、sha 一致性、
      // 计数上限）与身份判定正交，调用方拿到 `exec` 后照旧执行。
      const broadcastTargets = readBroadcastTargetIds(exec);
      if (broadcastTargets.length > 0) {
        if (
          broadcastTargets.length >
          ArtifactsService.BROADCAST_UPLOAD_AUTH_MAX_TARGETS
        ) {
          // 超上限**不猜**（成本闸，见该常量的头注）：fail-closed，且与修复前
          // 的可观测行为一致（此前恒 403），只是多了一个可区分的 reason。
          this.logger.warn(
            `correctness #3: broadcast execution ${execId} declares ${broadcastTargets.length} targets — ` +
              `above the ${ArtifactsService.BROADCAST_UPLOAD_AUTH_MAX_TARGETS} artifact-auth ceiling; ` +
              `artifact upload stays fail-closed for this execution`,
          );
          throw new AppError(
            ErrorCode.ARTIFACT_UPLOAD_REQUIRES_EXECUTOR_TOKEN,
            {
              execId,
              reason: "broadcast_target_scan_exceeded",
              nextStep:
                "该执行是广播执行且扇出目标数超过产物上传鉴权的候选上限，无法把令牌绑定到目标集合：请改由中台代传产物，或把广播扇出面收敛到上限以内",
            },
          );
        }
        for (const targetId of broadcastTargets) {
          if (
            await this.executorService.validateExecutorToken(targetId, token)
          ) {
            this.logger.debug(
              `correctness #3: artifact upload for broadcast execution ${execId} authenticated as target executor ${targetId}`,
            );
            return exec;
          }
        }
        // 令牌合法但不是本次广播的目标（或根本不是任何目标的令牌）⇒ 403。
        // 刻意不复用 `executor_address_unbound` 的文案：那个文案让执行器去
        // "重新注册回填地址"，而广播行**永远**不会有地址——照它排查是死路。
        throw new AppError(ErrorCode.ARTIFACT_UPLOAD_REQUIRES_EXECUTOR_TOKEN, {
          execId,
          reason: "broadcast_target_mismatch",
          nextStep:
            "该执行是广播执行（没有单个 executorAddress），且上传令牌不对应本次广播的任何目标执行器：请确认上传来自本次广播实际接单的执行器，或由中台代传产物",
        });
      }
      // SEC-1：没有 executorAddress 就无法把 per-executor 令牌绑定到具体执行器
      // 行——此时唯一还能通过的凭据是共享令牌，而它已被渠道 1 拒绝。fail-closed
      // 用 403 而非 401：令牌**形态**可能是合法的 per-executor 令牌，失败原因是
      // 执行行缺身份锚点（服务端状态 / 迁移面），调用方无从"改参重试"。
      // 走到这里的是**没有目标集合**的执行行：单播但地址未回填（执行器还没再次
      // 注册/心跳），或迁移前的存量广播行（`broadcastTargetIds` 为 NULL）。
      throw new AppError(ErrorCode.ARTIFACT_UPLOAD_REQUIRES_EXECUTOR_TOKEN, {
        execId,
        reason: "executor_address_unbound",
        nextStep:
          "该执行行没有 executorAddress，无法把 per-executor 令牌绑定到具体执行器：请让执行器重新注册（心跳会回填地址）后再上传，或请管理员核对该执行行的注册记录",
      });
    }
    // ADR-017 阶段 3：同址任一行匹配即通过 —— 执行行只记地址不记行身份，
    // pull 同址多行并存时按地址取单行会误拒合法上传（见 executor.service
    // validateTokenByAddressAnyRow 头注）。判定强度不变。
    const ok = await this.executorService.validateTokenByAddressAnyRow(
      exec.executorAddress,
      token,
    );
    if (ok) return exec;
    throw new AppError(ErrorCode.EXECUTOR_CREDENTIAL_INVALID);
  }
}
