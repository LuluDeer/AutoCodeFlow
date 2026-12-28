/**
 * 切片 E1：工作台会话 → SOP 管线直连（「审批 → SOP 化执行」的最后一跳）。
 *
 * 语义：把一个 **commit 锚定的工作台会话**（createSession 写入
 * context.goal / sopId / cardHash 的 sop_authoring 会话）转写为一份
 * **业务人自己名下的新 SOP 草稿**：
 *   · slug 由 goal 归一化生成（冲突自动 -2/-3…，绝不覆盖既有 SOP）；
 *   · title = 方案卡标题（服务端按 goal/cadence/params 确定性重建，防篡改）；
 *   · bodyMarkdown = goal + cadence + 会话步骤序列 + acceptance 文案；
 *   · front-matter 沿用 buildDraftPayloadFromCard 的草稿档契约
 *     （capabilities 白名单内 + platform/task_status 占位验收）。
 *
 * ## 校验链（任一不达即 409/404，绝不静默降级）
 *   ① 会话存在 + 归属（USER 仅本人，ADMIN 任意）→ 否则 404（防枚举同码）；
 *   ② commit 已成功：contextJson 携带 goal + sopId + cardHash 三锚点；
 *   ③ 卡未漂移：按入参重建 cardHash 必须与 context 锚点一致；
 *   ④ 审批已 consumed：该 sop 的 sop_publish 审批单（sop_review 会话上）
 *      status === "consumed"（主管批准 + 系统代理执行均已完成）。
 *
 * ## 硬边界
 *   · **绝不调用 publish**——转换只产 draft；发布仍走人工闸（publish 端点）。
 *   · **不修改 commit 落库的原 workbench-<hash> 草稿**——那份行的生命周期
 *     归 ADR-045 发布链管；转换产出的是一份全新的用户草稿。
 *   · 与 SOP 管线复用同一入口：sops.draft（POST /api/sop 同源），草稿档
 *     校验（strict:false）逐字复用，不新开旁路。
 */
import {
  Inject,
  Injectable,
  Logger,
  Optional as NestOptional,
} from "@nestjs/common";
import { ModuleRef } from "@nestjs/core";

import { normalizeSopSlug } from "../ai/ai-json";
import { AppError } from "../../common/errors/app-error";
import { ErrorCode } from "../../common/errors/error-codes";
import { isUniqueViolation } from "../../common/utils/pg-unique-violation.util";
import type { Sop } from "../sop/entities/sop.entity";
import { UserRole } from "../users/entities/user.entity";
import { SopService } from "../sop/sop.service";
import { AgentSessionService } from "../agent/runtime/agent-session.service";
import { AgentApprovalsService } from "../agent/runtime/agent-approvals.service";
import { AuditService } from "../audit/audit.service";
import {
  buildDraftPayloadFromCard,
  rebuildCardFromInput,
} from "./preview-validator";
import type {
  WorkbenchConvertSessionInput,
  WorkbenchConvertSessionResult,
} from "./workbench-convert.port";

/** 极简框架替身可能缺 Optional/Inject 装饰器；缺席降级 no-op。 */
const noopDecorator: (...args: any[]) => any = () => undefined;
const Optional: (...args: any[]) => any =
  typeof NestOptional === "function" ? NestOptional : noopDecorator;
const InjectDecorator: (...args: any[]) => any =
  typeof Inject === "function" ? Inject : noopDecorator;

/** slug 冲突消解的最大尝试次数（base-2 … base-50；再多即视为参数异常）。 */
const SLUG_MAX_SUFFIX = 50;

/** body 内步骤列表的收录上限：会话步骤可能很长，草稿正文只收录前 N 条。 */
const BODY_STEPS_MAX = 20;

/** 单条步骤正文在草稿中的截断长度（完整正文仍留在会话时间线里）。 */
const BODY_STEP_CLIP = 200;

/**
 * convert 来源唯一键前缀。sessionId 是 UUID、不可变、每次 convert 入参恒在，
 * 比从「哪张consumed审批单」派生更稳定（同一复核会话可能有多张 consumed 单，
 * 取哪张有歧义）。加前缀让这列一眼可辨来源，也避免与其他来源的键碰撞。
 *
 * 对应 sops.convertKey varchar(160) + uq_sops_convertKey 部分唯一索引。
 */
const SOP_CONVERT_KEY_PREFIX = "convert:";

/** 由工作台会话 id 派生跨进程/重启复用的 convert 幂等键。 */
export function buildSopConvertKey(sessionId: string): string {
  return `${SOP_CONVERT_KEY_PREFIX}${sessionId}`;
}

export type {
  WorkbenchConvertSessionInput,
  WorkbenchConvertSessionResult,
} from "./workbench-convert.port";

/** 进程内 convert 结果缓存上限与 TTL（未命中时走 DB convertKey 唯一约束兜底）。 */
export const CONVERT_RESULT_CACHE_MAX_ENTRIES = 2000;
export const CONVERT_RESULT_CACHE_TTL_MS = 24 * 60 * 60 * 1000;

/** 有界 LRU + TTL 缓存：防止常驻进程内转换结果映射无界增长。 */
class BoundedTtlLruMap<V> {
  private readonly entries = new Map<string, { value: V; expiresAt: number }>();

  constructor(
    private readonly maxEntries: number,
    private readonly ttlMs: number,
  ) {}

  get size(): number {
    return this.entries.size;
  }

  get(key: string): V | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (Date.now() >= entry.expiresAt) {
      this.entries.delete(key);
      return undefined;
    }
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: V): void {
    const now = Date.now();
    this.entries.delete(key);
    this.entries.set(key, { value, expiresAt: now + this.ttlMs });
    if (this.entries.size <= this.maxEntries) return;
    for (const [k, entry] of this.entries) {
      if (this.entries.size <= this.maxEntries) return;
      if (now >= entry.expiresAt) this.entries.delete(k);
    }
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }

  delete(key: string): boolean {
    return this.entries.delete(key);
  }

  clear(): void {
    this.entries.clear();
  }
}

@Injectable()
export class ConvertToSopService {
  private readonly logger = new Logger(ConvertToSopService.name);

  constructor(
    private readonly sops: SopService,
    // ModuleRef 惰性解析 AgentSessionService / AgentApprovalsService /
    // AuditService（与 workbench.module 的 RELEASE_* 端口同一时机纪律：
    // 模块实例化期 provider 可能还是空壳，调用时才 get）。
    @Optional()
    @InjectDecorator(ModuleRef)
    private readonly moduleRef?: ModuleRef | null,
  ) {}

  /**
   * convert 幂等：与 release-approval.service 的 withSessionLock 同构——进程内
   * 按会话 key 串行，命中结果缓存直接返回首次草稿。
   *
   * 为何必须「锁 + 缓存」一起做：slugExists→draft 是 check-then-create。只串行
   * 不缓存时，第二个调用在锁内会看到 base 已被占用、转而去建 base-2，仍产出
   * 两份草稿；缓存把「同一会话的重复/并发 convert」塌缩为一次落库、同一 slug。
   *
   * 边界：仅单进程有效；多 pod / 进程重启的兜底由 `sops.convertKey` 的部分
   * 唯一索引承担（draft 写键 → 23505 → 按 convertKey 回读胜者），二者是纵深
   * 防御关系，不是二选一。
   */
  private readonly convertLocks = new Map<string, Promise<void>>();
  private readonly convertResults =
    new BoundedTtlLruMap<WorkbenchConvertSessionResult>(
      CONVERT_RESULT_CACHE_MAX_ENTRIES,
      CONVERT_RESULT_CACHE_TTL_MS,
    );

  private async withConvertLock<T>(
    key: string,
    task: () => Promise<T>,
  ): Promise<T> {
    const prior = this.convertLocks.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chain = prior.then(() => current);
    this.convertLocks.set(key, chain);
    await prior;
    try {
      return await task();
    } finally {
      release();
      if (this.convertLocks.get(key) === chain) {
        this.convertLocks.delete(key);
      }
    }
  }

  private sessionsRef(): AgentSessionService | null {
    try {
      return (
        this.moduleRef?.get(AgentSessionService, { strict: false }) ?? null
      );
    } catch {
      return null;
    }
  }

  private approvalsRef(): AgentApprovalsService | null {
    try {
      return (
        this.moduleRef?.get(AgentApprovalsService, { strict: false }) ?? null
      );
    } catch {
      return null;
    }
  }

  private auditRef(): AuditService | null {
    try {
      return this.moduleRef?.get(AuditService, { strict: false }) ?? null;
    } catch {
      return null;
    }
  }

  /** 测试/极简装配缺口统一 fail-closed：端口缺席即 503，绝不半执行。 */
  private requireSessions(): AgentSessionService {
    const ref = this.sessionsRef();
    if (!ref) throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {});
    return ref;
  }

  private requireApprovals(): AgentApprovalsService {
    const ref = this.approvalsRef();
    if (!ref) throw new AppError(ErrorCode.DEPENDENCY_UNAVAILABLE, {});
    return ref;
  }

  /**
   * slug 是否已被占用。SopService.getBySlug 是既有公共读面（不存在抛
   * SOP_NOT_FOUND），这里借它做存在性判定，不在 sop 模块加新查询面。
   */
  private async slugExists(slug: string): Promise<boolean> {
    try {
      await this.sops.getBySlug(slug);
      return true;
    } catch (err: unknown) {
      // ⚠️ 不能用 `err instanceof AppError`：AppError 构造时会按状态码
      // setPrototypeOf 到 NestJS 内置异常类（NotFoundException 等），
      // instanceof AppError 恒为 false（app-error.ts 顶部注释的既有坑）。
      // 这里按 errorCode 字段做鸭子判定。
      const code = (err as { errorCode?: unknown } | null)?.errorCode;
      if (code === ErrorCode.SOP_NOT_FOUND) {
        return false;
      }
      throw err;
    }
  }

  /**
   * 会话步骤 → 有序列表片段（收录前 BODY_STEPS_MAX 条、单条截断）。
   * 步骤缺省（尚未开始运行）不阻断转换——正文里如实留一行占位说明。
   */
  private buildStepsSection(
    steps: Array<{ seq: number; role: string; content?: string | null }>,
  ): string {
    const usable = steps
      .filter(
        (s) => typeof s.content === "string" && s.content.trim().length > 0,
      )
      .slice(0, BODY_STEPS_MAX);
    if (usable.length === 0) {
      return "（本次会话尚无可收录的步骤记录；请结合时间线补齐步骤后发布）";
    }
    return usable
      .map(
        (s, i) =>
          `${i + 1}. [step ${s.seq} · ${s.role}] ${String(s.content).slice(0, BODY_STEP_CLIP).trim()}`,
      )
      .join("\n");
  }

  /**
   * 主转换入口（幂等）。进程内按 sessionId 串行 + 结果缓存；跨进程/重启由
   * `sops.convertKey` 的部分唯一索引兜底——重复 convert 即使算出 base-2 也不会
   * 留下第二行（23505 后回读同一 convertKey 的胜者草稿）。
   */
  async convert(
    input: WorkbenchConvertSessionInput,
  ): Promise<WorkbenchConvertSessionResult> {
    const key = input.sessionId;
    return this.withConvertLock(key, async () => {
      const cached = this.convertResults.get(key);
      if (cached) return cached;
      const result = await this.convertUnlocked(input);
      this.convertResults.set(key, result);
      return result;
    });
  }

  /** SOP 行 → convert 响应（正常落库与 23505 幂等命中共用同一映射）。 */
  private resultOf(
    sop: Pick<Sop, "id" | "slug">,
  ): WorkbenchConvertSessionResult {
    return {
      slug: sop.slug,
      sopId: sop.id,
      status: "draft",
      published: false,
      // SopsPage 现行深链契约是 ?sop=<id>（resolveSopDeepLink 只解析 sop 参数）。
      deeplink: `/sops?sop=${encodeURIComponent(String(sop.id))}`,
    };
  }

  /** 真正的转换实现：所有闸门 fail-closed；成功只产 draft，绝不发布。 */
  private async convertUnlocked(
    input: WorkbenchConvertSessionInput,
  ): Promise<WorkbenchConvertSessionResult> {
    const sessions = this.requireSessions();
    const approvals = this.requireApprovals();

    // ① 会话存在 + 归属（防枚举：不存在与越权统一 404，与交互面 assertOwner 同码）。
    const session = await sessions.findById(input.sessionId);
    const userId = Number(input.user?.id);
    if (!session) {
      throw new AppError("AGENT_SESSION_NOT_FOUND", {
        sessionId: input.sessionId,
      });
    }
    const identities = [
      Number.isFinite(userId) ? `user:${userId}` : null,
      input.user?.username ? `user:${input.user.username}` : null,
    ].filter((value): value is string => value !== null);
    const isAdmin =
      (input.user as { role?: string } | undefined)?.role === UserRole.ADMIN;
    if (
      !isAdmin &&
      (!session.createdBy || !identities.includes(session.createdBy))
    ) {
      throw new AppError("AGENT_SESSION_NOT_FOUND", {
        sessionId: input.sessionId,
      });
    }

    // ② commit 已成功：contextJson 携带三锚点（createSession 在 commit 成功后写入）。
    const context = (session.contextJson ?? {}) as Record<string, unknown>;
    const goal = String(context.goal ?? "").trim();
    const sourceSopId = String(context.sopId ?? "");
    const cardHash = String(context.cardHash ?? "").toLowerCase();
    if (!goal || !sourceSopId || !/^[0-9a-f]{16}$/.test(cardHash)) {
      throw new AppError("WORKBENCH_CONVERT_NO_COMMIT", {
        sessionId: input.sessionId,
      });
    }

    // ③ 卡未漂移：入参重建 hash 必须与会话锚点一致（客户端声称的任何 hash 不参与判定）。
    const rebuilt = rebuildCardFromInput({
      goal,
      cadence: input.cadence,
      params: input.params,
    });
    if (rebuilt.cardHash !== cardHash) {
      throw new AppError("WORKBENCH_CONVERT_CARD_DRIFT", {
        sessionId: input.sessionId,
      });
    }

    // ④ 审批已 consumed：定位该 sop 的 sop_review 会话 → 其 sop_publish 审批单
    //    必须 status === "consumed"（pending/granted/denied/expired 一律不算）。
    const review = await this.findReviewSessionBySop(sessions, sourceSopId);
    if (!review) {
      throw new AppError("WORKBENCH_CONVERT_APPROVAL_NOT_CONSUMED", {
        sessionId: input.sessionId,
        sopId: sourceSopId,
      });
    }
    const approvalRows = await approvals.listForSession(review.id);
    const consumed = approvalRows.some(
      (row) =>
        row.toolName === "sop_publish" &&
        row.status === "consumed" &&
        row.scope === "once",
    );
    if (!consumed) {
      throw new AppError("WORKBENCH_CONVERT_APPROVAL_NOT_CONSUMED", {
        sessionId: input.sessionId,
        sopId: sourceSopId,
      });
    }

    // ⑤ 源 SOP 存在性：commit 落库的行被删除/不存在即拒绝（404 走 SOP_NOT_FOUND 既有码）。
    const sourceSop = await this.sops.getSop(sourceSopId);

    // ⑥ slug：goal 归一化（复用 ai-json.normalizeSopSlug——与 SOP slug 校验正则
    //    ^[a-z0-9][a-z0-9-]{0,127}$ 同契约）；纯中文 goal 得空串时回落 cardHash 前缀。
    const base = normalizeSopSlug(goal) || `workbench-${cardHash.slice(0, 8)}`;
    let slug = base;
    for (let suffix = 2; await this.slugExists(slug); suffix += 1) {
      if (suffix > SLUG_MAX_SUFFIX) {
        throw new AppError(ErrorCode.VALIDATION_FAILED, {
          detail: `goal 归一化 slug「${base}」的冲突后缀已用尽（-${SLUG_MAX_SUFFIX}），请调整 goal 后重试`,
        });
      }
      slug = `${base}-${suffix}`;
    }

    // ⑦ 映射：front-matter 沿用 buildDraftPayloadFromCard 的草稿档契约
    //    （capabilities 白名单过滤 + platform/task_status 占位验收，strict:false 校验在
    //    该函数内部完成）；正文按任务规格 = goal + cadence + steps + acceptance。
    const payload = buildDraftPayloadFromCard(rebuilt.card, rebuilt.cardHash);
    const bodyMarkdown = [
      `# ${payload.title}`,
      "",
      "## 目标",
      goal,
      "",
      "## 触发",
      `${rebuilt.card.triggerText}（cadence: ${input.cadence}）`,
      "",
      "## 步骤",
      this.buildStepsSection(
        await this.readSessionSteps(sessions, input.sessionId),
      ),
      "",
      "## 目标与验收",
      rebuilt.card.acceptanceText,
      "",
      "## 预算",
      `最大轮次：${rebuilt.card.budget.maxTurns}`,
      "",
      "## 方案卡留痕",
      `cardHash: ${rebuilt.cardHash}`,
      `sourceSop: ${sourceSop.slug}（commit 落库的 ${sourceSopId}）`,
      `workbenchSession: ${input.sessionId}`,
      "",
      "> 本草稿由工作台会话 convert-to-sop 生成，尚未发布；发布与指派仍需管理员在 SOP 页完成。",
    ].join("\n");

    // ⑧ 草稿落库：与 POST /api/sop 完全同源（同一 draft 方法、同一校验、同一审计）。
    //    归属当前用户；绝不调 publish——status 恒为 draft。
    //    同时写入 convertKey：跨进程/重启后同一会话再次 convert 时，即便 slug
    //    已分配到 base-N，DB 部分唯一索引也会把第二次 INSERT 挡在 23505。
    let saved: Sop;
    try {
      saved = await this.sops.draft({
        slug,
        title: payload.title,
        frontMatterYaml: payload.frontMatterYaml,
        bodyMarkdown,
        applicationId: null,
        createdBy: `user:${userId}`,
        convertKey: buildSopConvertKey(input.sessionId),
        audit: {
          userId: Number.isFinite(userId) ? userId : null,
          username: input.user?.username ?? null,
          ip: input.ip ?? null,
        },
      });
    } catch (err: unknown) {
      // DB 级幂等命中：唯一冲突后按 convertKey 回读**胜者草稿**并返回。
      // 不重试 draft、不新建 base-N；查不到胜者则原错上抛（绝不伪装成功）。
      // 只认 23505：slug 唯一冲突（与其他会话/人工草稿撞名）也会走到这里，
      // 但那类冲突按 convertKey 查不到属于本次会话的行，仍会如实抛出。
      if (isUniqueViolation(err)) {
        const existing = await this.sops.getByConvertKey(
          buildSopConvertKey(input.sessionId),
        );
        if (existing) {
          this.logger.log(
            JSON.stringify({
              event: "workbench.convert_to_sop.idempotent_hit",
              sessionId: input.sessionId,
              attemptedSlug: slug,
              sopId: existing.id,
              slug: existing.slug,
            }),
          );
          return this.resultOf(existing);
        }
      }
      throw err;
    }

    // ⑨ 转换留痕（旁路纪律：审计失败只 warn，绝不把一次已成功的转换升级成 5xx）。
    try {
      await this.auditRef()?.log({
        action: "workbench.convert_to_sop",
        resource: "workbench",
        resourceId: saved.id,
        userId: Number.isFinite(userId) ? userId : undefined,
        username: input.user?.username,
        ip: input.ip ?? undefined,
        result: "success",
        detail: {
          sessionId: input.sessionId,
          sourceSopId,
          sourceSopSlug: sourceSop.slug,
          slug: saved.slug,
          cardHash: rebuilt.cardHash,
        },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `workbench.convert_to_sop audit skipped (bypass): sopId=${saved.id} — ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }

    this.logger.log(
      JSON.stringify({
        event: "workbench.convert_to_sop",
        sessionId: input.sessionId,
        sourceSopId,
        slug: saved.slug,
        sopId: saved.id,
      }),
    );

    return this.resultOf(saved);
  }

  /** 在 sop_review 会话中定位该 sop 的发布复核会话（contextJson.sopId 匹配）。 */
  private async findReviewSessionBySop(
    sessions: AgentSessionService,
    sopId: string,
  ): Promise<{ id: string } | null> {
    const page = await sessions.list({
      kind: "sop_review",
      page: 1,
      pageSize: 100,
    });
    const hit = page.items.find(
      (row) =>
        row.contextJson &&
        typeof row.contextJson === "object" &&
        !Array.isArray(row.contextJson) &&
        String((row.contextJson as Record<string, unknown>).sopId ?? "") ===
          sopId,
    );
    return hit ? { id: hit.id } : null;
  }

  /** 读会话步骤（转换正文用）；读取失败不阻断转换（正文留占位说明）。 */
  private async readSessionSteps(
    sessions: AgentSessionService,
    sessionId: string,
  ): Promise<Array<{ seq: number; role: string; content?: string | null }>> {
    try {
      return await sessions.listSteps(sessionId);
    } catch (err: unknown) {
      this.logger.warn(
        `readSessionSteps failed (bypass): sessionId=${sessionId} — ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
      return [];
    }
  }
}
