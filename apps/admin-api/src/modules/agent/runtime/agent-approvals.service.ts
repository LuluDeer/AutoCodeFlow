import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { createHash } from "node:crypto";
import {
  DataSource,
  In,
  IsNull,
  LessThan,
  MoreThan,
  Repository,
  type FindOptionsWhere,
} from "typeorm";
import { AppError } from "../../../common/errors/app-error";
import {
  AgentApproval,
  type AgentApprovalStatus,
} from "../entities/agent-approval.entity";
import type { AgentEventInput } from "../entities/agent-event.entity";
import { UserNotificationService } from "../../user-notification/user-notification.service";
import { notifyPendingAgentApproval } from "../../approval-center/approval-recipient.util";
// N17：一句话审批的解析口径（纯函数，唯一事实源）。
import { parseApprovalPhrase } from "./approval-phrases";
// R9：23505 **按约束名归因**（只认 `UQ_agent_approvals_approvalKey`；见 util 头注）。
import {
  AGENT_UNIQUE_CONSTRAINTS,
  isOwnUniqueViolation,
} from "./agent-unique-violation.util";

/**
 * A1 审批闭环（实施轮 #12 → 执行侧闭环 #14）：审批单的落库、状态翻转与领取。
 *
 * 状态迁移：pending → granted / pending → denied（人工处置，条件写）；
 * granted → consumed（执行体在副作用之前**原子领取**，一张单只能用一次）。
 * 写路径统一走**条件 UPDATE**（ADR-026 规则 4）：两个管理员同时点批准、或批准
 * 与拒绝撞在同一张单上时，命中 0 行的一方拿到 APPROVAL_ALREADY_DECIDED——
 * 审批单的结论只能有一个，先到者赢。
 */
/**
 * 待审批单的有效期（7 天）。
 *
 * 超过即由维护扫描标 `expired` 并收敛对应会话——否则没人点的审批会让会话
 * 永久 waiting_input（既不执行也不失败），运营看板上永远挂着一条待办。
 * 7 天足够覆盖「周五提交、下周一处理」的真实节奏。
 */
export const AGENT_APPROVAL_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * R9-FIX：`expireStalePending` 单拍扫描上限（见该方法内的取值理由）。
 * 与 `sweepStaleRunning` 的 `take: 1000` 同款纪律：扫描类操作必须有界。
 */
export const EXPIRE_STALE_PENDING_SCAN_CAP = 1000;

/**
 * granted 未消费单的周期补唤醒静默窗（2 分钟）。
 *
 * 刚批准的单由 decide 入口同步 resume，给队列/worker 留出正常消费时间；
 * 只有超过该窗口仍 granted 的单才进入周期 probe，避免与在途恢复双跑。
 * 未注册新配置面，先用常量（与 7 天 TTL 相比是纯保守下限）。
 */
export const AGENT_GRANTED_WAKEUP_QUIET_MS = 2 * 60_000;

/**
 * granted 补唤醒候选的单拍扫描上限（有界，与 EXPIRE_STALE_PENDING_SCAN_CAP
 * 同款纪律）：cron 每 10 分钟一拍，200 条/拍足够覆盖真实卡死面，且不会把
 * 单拍拖成分钟级；更老的卡死单按 decidedAt 升序在后续拍继续处理。
 */
export const AGENT_GRANTED_WAKEUP_SCAN_CAP = 200;

/**
 * R303 批量撤销的有界 keyset 分页参数。
 *
 * 每页取 PAGE_SIZE 条参与撤销，另取 1 条 lookahead 判断“是否还有下一页”；
 * MAX_PAGES 封顶扫描次数，硬上限 = 1000 条已处理授权。
 */
export const SESSION_GRANT_REVOKE_PAGE_SIZE = 100;
export const SESSION_GRANT_REVOKE_MAX_PAGES = 10;

/**
 * **N3（R8 缩窄版）：进入「策略指纹」的策略项**。
 *
 * 只收「决定这次调用要不要人点头、以及点头是否仍然成立」的四项：
 *   · `writeRequiresApproval` / `dangerousRequiresApproval` —— 哪类 needs 人批
 *   · `allowDangerous` —— 危险类是否**允许**（更严：它连审批机会都不给，
 *     闸门 ⑥ 里已批准的单也不能覆盖它）
 *   · `executableSourceGate` —— C1 那道闸的开关（同样不受审批单覆盖，闸门 ⑦）
 *
 * **刻意不收**（每条都是判断，不是遗漏）：
 *   · `maxCallsPerTool` / `maxConsecutiveFailures`（速率与熔断）：限制的是
 *     "还能调几次"，不是"这份授权是否仍被允许"。算进来会让「调高单工具配额」
 *     这类纯容量调整作废全部在途授权——那是误伤，不是收紧。
 *   · `blockSelfApproval`（四眼原则）：约束的是**处置人身份**（谁能点批准），
 *     在 `decide` 那一刻求值；放进指纹会让「打开四眼原则」把昨天的单全判死，
 *     而昨天的单**当时确实合规**。
 *   · 工具注册表版本 / 进程代 / leader 代：R8 逐字否决——绑 epoch 等于每次
 *     部署作废待批单，推翻 7 天窗口承诺。工具集变更对「这份授权是否仍成立」
 *     的影响走**代码即策略**：闸门七道每次执行都重跑（含 ⑦）。
 */
export const APPROVAL_POLICY_FINGERPRINT_KEYS = [
  "agent.policy.writeRequiresApproval",
  "agent.policy.dangerousRequiresApproval",
  "agent.policy.allowDangerous",
  "agent.policy.executableSourceGate",
] as const;

/** 参与指纹求值的策略项取值（供 spec 断言"覆盖项集合"与实现不漂移）。 */
export interface ApprovalPolicySnapshot {
  writeRequiresApproval: boolean;
  dangerousRequiresApproval: boolean;
  allowDangerous: boolean;
  executableSourceGate: boolean;
}

/**
 * 策略指纹的确切定义（N3）。
 *
 * ```
 * fingerprint = sha256( canonicalJson({ <4 个策略项，键名由 canonicalJson 排序> }) ).hex
 * ```
 *
 * 三条性质（缺一不可）：
 *   ① **确定性**：`canonicalJson` 递归按键名排序、数组保序、undefined 掉键，
 *      同样的策略取值必然得到同一个 64 位 hex（跨进程、跨副本、跨重启一致）。
 *   ② **与策略相关、与部署无关**：只吃上面四项的**取值**。部署新版本不改变它
 *      （R8：不绑 epoch）；改了策略配置才改变它（这正是要的语义）。
 *   ③ **不含内容**：不哈希参数、不哈希工具名——指纹回答"授权所依据的政策是否
 *      还是同一套"，不是"批的是不是同一次调用"（那是 `approvalKey` /
 *      `argsDigest` 的职责）。
 *
 * 调用方从**权威来源**取值：`AgentBoundaryService.resolveApprovalPolicy()` 与
 * `resolveExecutableSourceGate()`——与闸门真正用的求值逻辑同一份。另写一套读
 * 配置的口径会让指纹与闸门漂移（指纹说"没变"、闸门行为变了），那比没有指纹更坏。
 */
export function computeApprovalPolicyFingerprint(
  policy: ApprovalPolicySnapshot,
): string {
  return createHash("sha256")
    .update(
      canonicalJson({
        "agent.policy.allowDangerous": policy.allowDangerous,
        "agent.policy.dangerousRequiresApproval":
          policy.dangerousRequiresApproval,
        "agent.policy.executableSourceGate": policy.executableSourceGate,
        "agent.policy.writeRequiresApproval": policy.writeRequiresApproval,
      }),
    )
    .digest("hex");
}

/**
 * 审批领取失败的**三态可断言理由**（`explainConsumeFailure` 的返回闭集）。
 *
 *   · `policy_changed` —— 行存在且仍 granted，但记录的指纹与当前不一致/缺失；
 *   · `not_granted`    —— 行不是 granted（已被别处领取 / 被拒 / 过期）；
 *   · `missing`        —— 行不存在。
 */
export type ConsumeFailureReason = "policy_changed" | "not_granted" | "missing";

/**
 * 领取失败判据的**纯函数**形态（R3）：只吃判定所需的两列，不碰仓储。
 *
 * 与 `AgentApprovalsService.explainConsumeFailure()` **逐字同口径**——后者是
 * 「查行 → 调本函数」的薄壳（保留给外部调用方，`missing` 语义不变）；收件箱
 * `pending()` 的卡点行已在内存，直接喂本函数即**零额外查询**。
 *
 * `row` 允许 null：只有查库路径会产生「行不存在」，内存路径恒有行
 * （`missing` 分支在收件箱路径不可达，见 `pending()` 的调用点）。
 */
export function explainConsumeFailureFromRow(
  row: Pick<AgentApproval, "status" | "policyFingerprint"> | null,
  currentPolicyFingerprint: string | null,
): ConsumeFailureReason {
  if (!row) return "missing";
  if (row.status !== "granted") return "not_granted";
  if (
    !currentPolicyFingerprint ||
    !row.policyFingerprint ||
    row.policyFingerprint !== currentPolicyFingerprint
  ) {
    return "policy_changed";
  }
  return "not_granted";
}

/**
 * R299-A：授权行在**当前策略**下的派生一致性状态（三态闭集）。
 *
 *   · `current` —— 行记录的策略指纹与当前一致 ⇒ 授权仍可用（`usable=true`）；
 *   · `stale`   —— 快照可用，但行指纹与当前不一致（**含历史行指纹为 NULL**）⇒
 *     下一次同参命中会在 consume 处被 `policy_changed` 拒（与
 *     `explainConsumeFailureFromRow` 同一判据），需重新审批（`usable=false`）；
 *   · `unknown` —— **策略快照服务缺席/不可用**，无法判断（`usable=null`）。
 *
 * **`unknown` 不等于 `stale`**：它既不代表授权已失效，也不代表可用；前端不得把
 * `null` 当 `false` 渲染成「不可用」。
 *
 * 取舍：列表面**只回派生状态**，不回传原始 `policyFingerprint`（指纹可能成为策略
 * 版本侧信道）；与 consume 失败口径严格对齐——被判 `stale` 的行，正是
 * `explainConsumeFailure` 会归到 `policy_changed` 的那一类。
 */
export type GrantPolicyState = "current" | "stale" | "unknown";

/**
 * 授权行指纹 vs 当前策略指纹 → 派生状态。`current=null` 表示策略快照不可用。
 *
 * 纯函数：不碰仓储、不抛异常；快照缺席时调用方拿 `unknown`/`null`，列表仍 200。
 */
export function classifyGrantPolicyState(
  rowFingerprint: string | null,
  currentFingerprint: string | null,
): { policyState: GrantPolicyState; usable: boolean | null } {
  if (currentFingerprint === null) {
    return { policyState: "unknown", usable: null };
  }
  if (rowFingerprint !== null && rowFingerprint === currentFingerprint) {
    return { policyState: "current", usable: true };
  }
  return { policyState: "stale", usable: false };
}

/**
 * **会话级同参免审的准入门槛**（S1-C2 / R9）：只有这 3 个「收敛操作」可进。
 *
 * 共同点：**效果收敛、可再操作收口**——
 *   · `stop_deployment`：停掉在跑部署（可重新部署回去）；
 *   · `rollback_task_version`：回滚到**已存在的版本快照**（目标是既有事实，
 *     不是新载荷）；
 *   · `upgrade_deployment`：升到**已发布的**应用版本。
 * 三者都不产生"以后会被无门执行的新产物"，也不接受自由文本载荷。
 *
 * **明确排除（不是遗漏，是判断）**：
 *   · `sop_publish` —— 发布权 = **间接指令注入权**（`tool-registry.ts` 该段原话：
 *     SOP 会成为执行器 Agent 的执行依据）。会话级放行等于"本会话内可反复改写
 *     执行器的行为依据"，与提示注入叠加后是同构物。
 *   · `update_task` —— 改任务定义（含脚本/代码源 patch），产物会被后续
 *     trigger/cron **无门执行**。
 *   · 其余 write 工具（如 `create_task_from_template`）同理不进白名单——
 *     白名单是**准入**（默认拒绝），不是"黑名单之外都放行"。
 *
 * 这份表是**代码即策略**，不随配置变化，故不进策略指纹（指纹记录的是"批这份
 * 授权时闸门依据的那套**可配**策略"）。改它 = 改代码 = 走代码评审。
 */
export const SESSION_SCOPE_ELIGIBLE_TOOLS: ReadonlySet<string> = new Set([
  "rollback_task_version",
  "stop_deployment",
  "upgrade_deployment",
]);

/**
 * 显式排除清单（与白名单**互斥**）。
 *
 * 保留它是为了让"排除"可被机械断言，而不是只靠"没写进白名单"这一隐式事实
 * ——隐式排除在评审里看不见，而这两条恰恰是最需要写清理由的。
 */
export const SESSION_SCOPE_EXCLUDED_TOOLS: ReadonlySet<string> = new Set([
  "sop_publish",
  "update_task",
]);

/**
 * 会话级免审**派生授权行**的键（与 `buildKey` 的键空间不相交）。
 *
 * `aprs-<sessionId>-<sha256("session"|toolName|argsDigest)[:16]>`
 *   · 前缀 `aprs-` ≠ `apr-` ⇒ 既有 `approvalKey` 公式**一个字节都没动**
 *     （R9 硬约束：它同时是 `agent_tool_calls.approvalId` 的逻辑外键 + 唯一
 *     约束，改公式会让在途 pending 单算不出旧键、失联到 TTL 过期）；
 *   · 同一 `(会话, 工具, 参数)` 确定性同键 ⇒ 重复授予命中同一行、不堆行。
 */
export function buildSessionGrantKey(
  sessionId: string,
  toolName: string,
  argsDigest: string,
): string {
  const digest = createHash("sha256")
    .update(`session|${toolName}|${argsDigest}`)
    .digest("hex")
    .slice(0, 16);
  return `aprs-${sessionId}-${digest}`;
}

/**
 * R300/R302：撤销会话级免审授权的审计 action/resource 字面量。
 *
 * 事实源在 `common/constants/agent-audit-actions`（避免 audit 模块为读面谓词
 * 反向依赖 agent 模块）；这里再导出只是为了保持既有 import 路径不断——
 * controller 与 e2e 仍从本 service 导入 `AGENT_SESSION_GRANT_REVOKE_AUDIT_ACTION`。
 */
export {
  AGENT_SESSION_GRANT_REVOKE_AUDIT_ACTION,
  AGENT_SESSION_GRANT_AUDIT_RESOURCE,
} from "../../../common/constants/agent-audit-actions";

/** 该工具是否可进会话级免审（白名单 ∧ 不在排除清单）。 */
export function isSessionScopeEligible(toolName: string): boolean {
  return (
    SESSION_SCOPE_ELIGIBLE_TOOLS.has(toolName) &&
    !SESSION_SCOPE_EXCLUDED_TOOLS.has(toolName)
  );
}

/**
 * 审批决定的三种**状态变化**（`approval_decided` 事件的 `status`）。
 *
 * 直接从既有 `AGENT_APPROVAL_STATUSES` **取子集**，不新造词（纪律 1）：
 * `pending` / `expired` 不是「决定」——前者是初态、后者是系统的超时收口
 * （无人处置 ⇒ 不构成一次人工决定，见 `expireStalePending` 的说明）。
 */
export type ApprovalDecidedStatus = Extract<
  AgentApprovalStatus,
  "granted" | "denied" | "consumed"
>;

/**
 * `approval_decided` 事件里的**人工决策种类**。
 *
 * 与 `status` 刻意分开：`withdraw`（工作台创建者撤回）在库里和 `deny` 一样都是
 * `status=denied`，审计面只看 status 分不出「管理员拒绝」与「本人撤回」。本字段
 * 只对显式传入的处置路径落（agent 主线现有调用不传 ⇒ payload 形状逐字不变，
 * 兼容既有 4 键契约）；工作台 grant/deny/withdraw 三条路径都传。
 */
export type ApprovalDecisionKind = "grant" | "deny" | "withdraw";

/**
 * `approval_decided` 事件的**确切 payload**（S7-G1 第四阶段）。
 *
 * ```json
 * { "approvalKey": "apr-<sessionId>-<hash16>", "status": "granted",
 *   "decidedBy": "alice", "decidedAt": "2026-11-02T02:00:00.000Z" }
 * ```
 *
 * 四个字段都是**投影重建文案的最小闭包**，多一个都不放：
 *   · `approvalKey` —— 与 `agent_tool_calls.approvalId` 同一个键空间（审批单
 *     落库时就是它），投影靠它把「决定」对到「哪次调用」。同时也是一把回到
 *     `agent_approvals` 的引用键：要看 `preview` / `argsDigest` 就按它回读，
 *     **不**在本表复制一份（长期保留的审计面，宁可少记）。
 *   · `status` —— 决定本身（granted / denied / consumed）。快照侧三句文案由它
 *     分支，因此它必须是事件里的一等公民而不是推导物。
 *   · `decidedBy` —— 谁做的决定。快照文案里逐字出现（`${decidedBy ?? "管理员"}`），
 *     所以它必须在事件里，否则投影只能猜。`null` 的语义见 `emitConsumed`：
 *     consume 由执行体发起，不是人。
 *   · `decidedAt` —— 这次状态变化的时刻（ISO 字符串，jsonb 里不缺精度）。
 *     文案不用它，但取证要用：没有它就无法回答「批了多久之后才执行」。
 *
 * **刻意不放**：`preview` / `argsDigest` / 参数 / 审批理由。前两者是**可回读**的
 * 脱敏引用（本表长期保留，复制一份只是把敏感面翻倍），后两者本来就不该进审计面。
 */
export function buildApprovalDecidedPayload(input: {
  approvalKey: string;
  status: ApprovalDecidedStatus;
  decidedBy: string | null;
  decidedAt: Date;
  /** 显式人工决策种类（grant/deny/withdraw）。缺席时不落键，保持旧事件兼容。 */
  decision?: ApprovalDecisionKind;
}): Record<string, unknown> {
  return {
    approvalKey: input.approvalKey,
    status: input.status,
    // 显式 null 而不是 undefined：undefined 会在 JSON 序列化时整键消失，
    // 让「没有署名人」与「旧版事件没记这个字段」变得不可区分。
    decidedBy: input.decidedBy ?? null,
    decidedAt: input.decidedAt.toISOString(),
    // 撤回与拒绝在库里都是 status=denied，只有 decision 能区分；调用方（工作台
    // 审批处置）显式传入时才落，agent 主线既有 grant/deny/consume 零改动。
    ...(input.decision ? { decision: input.decision } : {}),
  };
}

/**
 * 「写事件」的**最窄端口**（S7-G1 第四阶段）。
 *
 * 审批决定要落一条 `approval_decided`，而「原子分配会话内 `seq` 再插入」这件事
 * 只有 `AgentSessionService.appendEvents` 一份实现（那份 SQL 的不变量见其注释）。
 * 但 `AgentSessionService` 已经 `@Optional()` 依赖本服务（TTL 扫描要
 * `expireStalePending`），反向构造器注入会形成 provider 环、只能靠 `forwardRef`
 * 拆，且会让本服务的单测（`new AgentApprovalsService(repo)`）必须编造一个
 * 半边服务替身。
 *
 * 所以依赖方向保持单向、由**事件表的拥有者**在装配完成时把能力注册进来：
 * 本服务只认这个接口，不认识 `AgentSessionService`。未注册（单测直接 new /
 * 裁剪部署）时 `emit*` 是**空操作**——事件是旁路，缺一条不改变主链（与
 * `tryAppendEvent`「永不抛出、失败返回 null」的契约同款）。
 */
export interface AgentApprovalEventSink {
  tryAppendEvent(
    sessionId: string,
    event: AgentEventInput,
  ): Promise<number | null>;
}

/**
 * Wave 60 · R16 净室：审批结算结果的**幂等重推**回执。
 *
 * `repushDecision` 对同一张已结算审批单（granted / denied / consumed）补发
 * `approval_decided` 事件：先按 (sessionId, approvalKey, status) 查重，已存在
 * 即返回 already_present 不重复写；缺失才补一条。重复调用永远至多落一条事件。
 */
export interface ApprovalDecisionRepushResult {
  outcome: "repushed" | "already_present" | "skipped";
  reason?: string;
  seq?: number | null;
}

@Injectable()
export class AgentApprovalsService {
  private readonly logger = new Logger(AgentApprovalsService.name);

  /** 事件写入端口（装配期由 `AgentSessionService` 注册；null = 旁路缺席）。 */
  private eventSink: AgentApprovalEventSink | null = null;

  constructor(
    @InjectRepository(AgentApproval)
    private readonly approvals: Repository<AgentApproval>,
    // W41 A-3：待办送达（会话创建人 + 启用 ADMIN + 生效受托人）为纯旁路；
    // @Optional 保证既有 `new AgentApprovalsService(repo)` 单测与裁剪装配零破坏。
    @Optional()
    private readonly dataSource?: DataSource | null,
    @Optional()
    private readonly notifications?: UserNotificationService | null,
  ) {}

  /**
   * 注册事件写入端口（由 `AgentSessionService` 构造时调用，见
   * `AgentApprovalEventSink` 的「为什么反向注册」）。
   */
  attachEventSink(sink: AgentApprovalEventSink): void {
    this.eventSink = sink;
  }

  /**
   * 申请键的**确定性**构造（实施轮 #14）。
   *
   * 键 = `apr-<sessionId>-<sha256(toolName|规范化参数) 前 16 位>`。同一会话里
   * 「同一工具 + 同一参数」的重试必须命中同一行（幂等），否则：
   *   · 模型每重试一次就多一张 pending 单（运营看板只增不减）；
   *   · 管理员批准的那张与模型正在等的调用不是同一行，「批准后重放即执行」
   *     这条链根本接不上。
   *
   * 参数规范化：对象按键名排序递归序列化，数组保持顺序（顺序是语义），
   * undefined 掉键（JSON 语义一致）。同一逻辑参数的不同书写（键序不同）
   * 得到同一键。
   *
   * S1-C3 起，同一份规范化也产出审批单上的 `argsDigest`（见
   * `computeApprovalArgsDigest`）——**不要**在这里以外的任何地方再写一份。
   */
  buildKey(
    sessionId: string,
    toolName: string,
    args: Record<string, unknown> | null,
  ): string {
    const digest = createHash("sha256")
      .update(`${toolName}|${canonicalJson(args)}`)
      .digest("hex")
      .slice(0, 16);
    return `apr-${sessionId}-${digest}`;
  }

  /** 申请落库。approvalKey 唯一约束保证重试不产生第二张单（幂等）。 */
  async request(input: {
    approvalKey: string;
    sessionId: string;
    toolName: string;
    reason: string;
    /**
     * 被批对象的参数摘要（S1-C3）。**必填**：新行的 NULL 只允许表示「本列上线前
     * 创建」这一件事，若这里可空，`argsDigest IS NULL` 就再也分不清「旧单」与
     * 「忘了采集」——而后者正是要防的静默降级。
     */
    argsDigest: string;
    /**
     * 脱敏 + 截断后的人类可读预览（S1-C3）。由调用方（tool-executor，持有既有
     * `sanitizeArgs`）构造后传入：**脱敏规则只允许有一份实现**，本服务不做第二遍。
     * null = 本次调用无参数。
     */
    preview: string | null;
    /**
     * 申请时的策略指纹（N3，迁移 1790000000087）。**必填**，理由同 `argsDigest`：
     * 新行的 NULL 只允许表示「本列上线前创建」这一件事；若这里可空，
     * `policyFingerprint IS NULL` 就再也分不清「旧单」与「忘了采集」。
     *
     * 由调用方（tool-executor，持有 `AgentBoundaryService`）从**闸门真正用的
     * 那份策略求值**里取值后算好传入——本服务不读 `ConfigService`，避免出现
     * 第二套读配置的口径（那会让指纹与闸门漂移）。
     */
    policyFingerprint: string;
  }): Promise<AgentApproval> {
    const row = this.approvals.create({
      approvalKey: input.approvalKey,
      sessionId: input.sessionId,
      toolName: input.toolName,
      reason: input.reason,
      argsDigest: input.argsDigest,
      preview: input.preview,
      policyFingerprint: input.policyFingerprint,
      // 新申请一律是 one-shot：会话级授权只能由**已批的那张单**派生
      // （见 deriveSessionGrant），不能由申请方自选。
      scope: "once",
      status: "pending",
    });
    try {
      // adr-026-exempt: 新建实体首次落库插入（非读取既有行后回写），不覆盖并发写入的既有状态
      const saved = await this.approvals.save(row);
      await this.notifyPendingApproval(saved);
      return saved;
    } catch (err: unknown) {
      // 唯一约束冲突 = 同一 approvalKey 已申请过（重试/重放）：返回既有单，
      // 让幂等语义对调用方透明。
      //
      // R9：**按约束名归因** —— 只有撞 `UQ_agent_approvals_approvalKey` 才是
      // 「同一 approvalKey 已存在」。撞**别的**唯一索引时原样外抛：把它当幂等
      // 命中会**返回一张无关的既有单**，调用方以为重放成功，实际拿到的单
      // 与本次申请无关 ⇒ **静默的错误归因**（正是 R5 指出的风险）。
      // `unknown`（读不到约束名）**维持原行为**（照旧按幂等命中处理）。
      if (isOwnUniqueViolation(err, AGENT_UNIQUE_CONSTRAINTS.approvalKey)) {
        const existing = await this.approvals.findOne({
          where: { approvalKey: input.approvalKey },
        });
        if (!existing) throw err;
        // A2（P2）：TTL 过期单必须可以复活，否则 approvalKey 被**永久钉死**。
        //
        // 死锁链：审批超时 → 维护扫描标 expired + 会话 failed（提示「重新
        // 发起」）→ 管理员 resume → 模型重提同一工具同参（buildKey 确定性）
        // → 这里命中同一行 expired 单 → 会话又 waiting_input；而 decide 只
        // 允许从 pending 出发，grant/deny 永远 409。这张单再也处置不了，
        // 每次 resume 都是白烧一轮 LLM。
        //
        // 因此 expired 视为「没人处理、需要新窗口」：条件写复位为 pending，
        // createdAt 刷新（TTL 从新窗口算），清掉上一轮的处置痕迹。
        //
        // 只复活 expired——denied/consumed/granted 仍是终点：复活它们等于给
        // 已被拒绝、或已经用过的副作用发第二张通行证（consume 的原子性正是
        // 为了「一次批准只放行一次」）。pending 无需任何动作，原样返回。
        if (existing.status === "expired") {
          const revived = await this.approvals.update(
            { id: existing.id, status: "expired" },
            {
              status: "pending",
              createdAt: new Date(),
              decidedBy: null,
              decidedAt: null,
              // 复活时**一并刷新**摘要与预览：本列上线前过期的旧单（两列 NULL）
              // 复活后会重新进入审批人的视野，此时必须带上这次的参数事实，
              // 否则「旧单」的空预览会一直跟着这张单。刷新不改变任何审批语义
              // （key 相同 ⇒ 规范化参数相同），只是把本次调用的事实写全。
              argsDigest: input.argsDigest,
              preview: input.preview,
              // N3：复活是**新一轮**授权窗口 ⇒ 指纹也按本次申请时点的策略重记。
              // 不刷新的话，一张过期单复活后仍带着旧策略的指纹，会被 consume 的
              // 比对判成"策略已变"——而它其实是刚刚重新申请的。
              policyFingerprint: input.policyFingerprint,
            },
          );
          if (revived.affected) {
            this.logger.warn(
              `Agent approval revived after TTL expiry: key=${input.approvalKey} ` +
                `session=${input.sessionId} tool=${input.toolName} ` +
                `previous=${existing.decidedBy ?? "unknown"} — 新一轮审批窗口已开启`,
            );
          }
          // 无论条件写是否命中都**重新读取**返回最新行：命中 0 说明并发方
          // （另一次 request 的复位、或人工处置）刚改过它，此时返回最新状态
          // 才是事实；抛错会让模型这一轮无谓失败。
          const latest = await this.findByKey(input.approvalKey);
          // W41 A-3：过期复活开启新一轮 pending 窗口，仅真正的复位赢家补发待办通知。
          if ((revived.affected ?? 0) > 0 && latest?.status === "pending") {
            await this.notifyPendingApproval(latest);
          }
          return latest ?? existing;
        }
        return existing;
      }
      throw err;
    }
  }

  /**
   * W41 A-3：pending 审批单新建 / 过期复活后向会话创建人 + 启用 ADMIN（及生效受托人）
   * 写入站内通知 `agent.approval.pending`。通知是纯旁路：任何失败只 warn，绝不阻断审批创建。
   */
  private async notifyPendingApproval(row: {
    approvalKey: string;
    sessionId: string;
    toolName: string;
    reason?: string | null;
  }): Promise<void> {
    try {
      await notifyPendingAgentApproval({
        notifications: this.notifications ?? null,
        dataSource: this.dataSource ?? null,
        approval: {
          approvalKey: row.approvalKey,
          sessionId: row.sessionId,
          toolName: row.toolName,
          reason: row.reason ?? null,
        },
        logger: this.logger,
      });
    } catch (err: unknown) {
      this.logger.warn(
        `agent approval pending notification failed (fail-open) key=${row.approvalKey}: ` +
          (err instanceof Error ? err.message : String(err)),
      );
    }
  }

  async findByKey(approvalKey: string): Promise<AgentApproval | null> {
    return this.approvals.findOne({ where: { approvalKey } });
  }

  async listForSession(sessionId: string): Promise<AgentApproval[]> {
    // **只列人工处置过的单**（scope='once'）。会话级授权行（scope='session'）是
    // 派生出来的**内部实现细节**——它不是「谁点了批准」，把它列出来会让运营
    // 在审批列表里看到一条并**没有人批过**的「已批准」记录（前端按统一形状渲染，
    // 分不清「人工批的」与「系统派生的」）。派生行的存在只对判定有意义
    // （findActiveSessionGrant），不需要出现在人的视野里。
    return this.approvals.find({
      where: { sessionId, scope: "once" },
      order: { createdAt: "ASC" },
    });
  }

  /**
   * 本会话当前生效的免审授权（scope=session + granted + 未过期），只读，不做撤销。
   *
   * R296-A：`listForSession` 刻意藏掉 `aprs-` 派生行，操作者看不到本会话当前
   * 有哪些免审授权在生效；本条只读面把它们列出来供核对。
   *
   * 口径边界（刻意如此）：
   *   · **不过滤白名单**——历史行若在白名单外也要能看见（核对面，不是准入判定）；
   *   · 不返回过期 / denied / once 行；
   *   · 不改 `findActiveSessionGrant` 的三项校验（白名单 / status+expiresAt /
   *     argsDigest+policyFingerprint 匹配）。
   *
   * R298-A：谓词补 `revokedAt: IsNull()` 显式约束——已撤销的派生行状态已翻到
   * `revoked`（本就不在 `status='granted'` 命中面内）；这道谓词是**防历史脏行**
   * 的双保险（万一存在状态未翻转但撤销痕迹已落的行），只加约束、不改既有语义。
   */
  async listActiveSessionGrants(
    sessionId: string,
    now: Date = new Date(),
    cursor?: { expiresAt: Date; approvalKey: string } | null,
  ): Promise<AgentApproval[]> {
    const base: FindOptionsWhere<AgentApproval> = {
      sessionId,
      scope: "session",
      status: "granted",
      revokedAt: IsNull(),
    };
    if (cursor === undefined) {
      return this.approvals.find({
        where: {
          ...base,
          expiresAt: MoreThan(now),
        },
        order: { expiresAt: "ASC" },
        take: 100,
      });
    }
    if (cursor === null) {
      // 批量撤销的首页游标：沿用只读面的 `> now` 谓词，但多取一条 lookahead。
      return this.approvals.find({
        where: {
          ...base,
          expiresAt: MoreThan(now),
        },
        order: { expiresAt: "ASC", approvalKey: "ASC" },
        take: SESSION_GRANT_REVOKE_PAGE_SIZE + 1,
      });
    }
    // 严格 keyset：(expiresAt, approvalKey) 字典序递增，不用 offset/skip。
    return this.approvals.find({
      where: [
        { ...base, expiresAt: MoreThan(cursor.expiresAt) },
        {
          ...base,
          expiresAt: cursor.expiresAt,
          approvalKey: MoreThan(cursor.approvalKey),
        },
      ],
      order: { expiresAt: "ASC", approvalKey: "ASC" },
      take: SESSION_GRANT_REVOKE_PAGE_SIZE + 1,
    });
  }

  /**
   * 撤销本会话的会话级免审授权（R298-A；R296 只读面的安全闭环）。
   *
   * ## 做什么 / 不做什么
   *
   * 条件 UPDATE 钉住 `approvalKey ∧ scope='session' ∧ status='granted' ∧
   * revokedAt IS NULL`，命中后把派生行翻到终态 `revoked` 并落 `revokedAt` /
   * `revokedBy`。并发竞争（另一次撤销、TTL 收口）由条件写的 affected 行数
   * 仲裁，与 `decide` / `consume` 同一纪律（ADR-026 规则 4）。
   *
   * 返回契约与 `decide` 对齐：
   *   · 返回 `null` —— 条件写 0 行且回读发现**单行不存在**（key 对不上）；
   *   · 抛 `AGENT_APPROVAL_ALREADY_DECIDED`（409）—— 行存在但当前不可撤销：
   *     已被撤销（`revoked`）、非会话级（`scope='once'`）、或已不是 `granted`
   *     （consumed/denied/expired）。`detail` / params 带当前 `status` 与 `scope`
   *     供排查，不复用新错误码。
   *
   * ## 为什么**不**补发 `approval_decided` 事件
   *
   * 撤销改变的不是**已发生调用**的投影，而是「下一次同参免审」的准入：被撤销
   * 的派生行此前只在 `findActiveSessionGrant` 准入判定里被命中，不对应一条
   * 已经落库的待决工具调用。`approval_decided` 事件的口径是「一次人工决定」
   * （granted/denied/consumed 白名单，见 `ApprovalDecidedStatus`）；补发一条
   * `revoked` 事件，会让事件目录多一个既不驱动会话状态、也不驱动 UI 文案的
   * 类型，投影侧白名单又必须为它补分支——污染决定状态口径。撤销留痕只落库
   * （本方法的条件写 + 下面一行审计日志），与派生行本身「从不自己发事件」的
   * 纪律一致。
   *
   * 边界：本方法**不**回滚已经入队 / 已 resume 的会话动作；已在执行体手里的
   * 调用按既有 consume 链路走完，撤销只封住后续同参命中。
   */
  async revokeSessionGrant(
    approvalKey: string,
    revokedBy: string,
    now: Date = new Date(),
  ): Promise<AgentApproval | null> {
    const updated = await this.approvals.update(
      {
        approvalKey,
        scope: "session",
        status: "granted",
        revokedAt: IsNull(),
      },
      { status: "revoked", revokedAt: now, revokedBy },
    );
    if ((updated.affected ?? 0) === 0) {
      const row = await this.findByKey(approvalKey);
      if (!row) return null;
      // 并发输家 / 不可撤销形态：行存在，但当前状态或范围不满足撤销前置。
      throw new AppError("AGENT_APPROVAL_ALREADY_DECIDED", {
        approvalKey,
        status: row.status,
        scope: row.scope,
        detail:
          row.scope !== "session"
            ? "非会话级授权不可撤销（仅 aprs- 派生行可被收回）"
            : `当前状态 ${row.status} 不可撤销（仅生效中的 granted 会话级授权可被收回）`,
      });
    }
    const row = await this.findByKey(approvalKey);
    if (!row) return null;
    this.logger.log(
      `Agent session grant revoked: approval=${approvalKey} session=${row.sessionId} ` +
        `tool=${row.toolName} revokedBy=${revokedBy} — 后续同参免审准入已关闭`,
    );
    return row;
  }

  /**
   * R303：批量撤销本会话内「策略已变更（stale）」的会话级免审授权（一键收口）。
   *
   * ## 复用既有写面，不写第二套 UPDATE
   *
   * 逐行委托 `revokeSessionGrant`（条件 UPDATE 钉 `approvalKey ∧ scope='session' ∧
   * status='granted' ∧ revokedAt IS NULL`，并发竞争由 affected 行数 + 回读仲裁）；
   * 本方法只做选行与归集成败，**不另造撤销 SQL / 条件写**。
   *
   * ## 选行口径
   *
   * `listActiveSessionGrants` 取出当前生效的会话级派生行；按
   * `classifyGrantPolicyState(row.policyFingerprint, currentFingerprint)` 过滤，只留
   * `policyState === "stale"`。历史行指纹为 NULL 天然落在 stale（该纯函数语义），
   * 无需额外分支。`current` 一致的行保持放行，不动。
   *
   * ## `currentFingerprint === null`：防御性返空
   *
   * 快照服务缺席 / 不可用 ⇒ 状态判定只能落到 `unknown`，**不能**把「读不到策略」当成
   * 「全部要撤」。这里直接返回 `{ revoked: [], skipped: [] }` 且**不查库**；controller
   * 在更外层先 503，本方法再兜一层，避免被别的调用方绕过后把 unknown 当 stale 乱撤。
   *
   * ## 串行 + 部分成功语义
   *
   * **串行执行**（不 `Promise.all` 打满池）：撤销是条件写 + 回读，并发压同一批行会
   * 放大行锁竞争与重复回读；逐行顺序走，每行的仲裁结果都确定可见、可归集。
   *
   * **部分成功是正确语义**：每行条件写独立仲裁——一笔失败（并发输家 / 已被 TTL 收口 /
   * 回读不存在）不该回滚另一笔已落库的撤销，也不该被一笔 DB 故障误伤。因此：
   *   · `revokeSessionGrant` 返回 `null`（key 回读不存在）⇒ `skipped`；
   *   · 抛 `AGENT_APPROVAL_ALREADY_DECIDED`（409，并发输家 / 已不可撤形态）⇒
   *     `skipped`；
   *   · **其它异常上抛**（DB 故障 / 连接断开）：不吞，交 controller 按 5xx 收口；
   *     已撤销的行保持撤销状态，不回滚。
   */
  async revokeStaleSessionGrants(
    sessionId: string,
    currentFingerprint: string | null,
    revokedBy: string,
    now: Date = new Date(),
  ): Promise<{
    revoked: AgentApproval[];
    skipped: string[];
    truncated: boolean;
  }> {
    const revoked: AgentApproval[] = [];
    const skipped: string[] = [];
    // 防御性兜层：unknown 不参与撤销判定，不查库、不撤任何行。
    if (currentFingerprint === null) {
      return { revoked, skipped, truncated: false };
    }

    let truncated = false;
    let cursor: { expiresAt: Date; approvalKey: string } | null = null;
    for (let page = 0; page < SESSION_GRANT_REVOKE_MAX_PAGES; page++) {
      const rows = await this.listActiveSessionGrants(sessionId, now, cursor);
      const pageRows = rows.slice(0, SESSION_GRANT_REVOKE_PAGE_SIZE);
      for (const row of pageRows) {
        const { policyState } = classifyGrantPolicyState(
          row.policyFingerprint,
          currentFingerprint,
        );
        if (policyState !== "stale") continue;
        try {
          const updated = await this.revokeSessionGrant(
            row.approvalKey,
            revokedBy,
            now,
          );
          if (updated) {
            revoked.push(updated);
          } else {
            // 条件写 0 行且回读不存在：并发方刚删掉该行（理论不可达），归 skipped。
            skipped.push(row.approvalKey);
          }
        } catch (err) {
          // AppError 按状态码挂到 Nest 内置异常原型上（见 app-error.ts），instanceof
          // AppError 不可靠；按稳定错误码判定，只收 409 ALREADY_DECIDED。
          const code =
            typeof err === "object" && err !== null && "errorCode" in err
              ? (err as AppError).errorCode
              : null;
          if (code === "AGENT_APPROVAL_ALREADY_DECIDED") {
            // 并发输家 / 已 revoked / once / 非 granted：本笔不撤，其余行继续。
            skipped.push(row.approvalKey);
            continue;
          }
          // DB 故障等其它异常不吞：上抛由上层 5xx 收口，已落库的撤销不回滚。
          throw err;
        }
      }
      if (rows.length <= SESSION_GRANT_REVOKE_PAGE_SIZE) break;
      const last = pageRows[pageRows.length - 1];
      if (!last?.expiresAt) break;
      cursor = { expiresAt: last.expiresAt, approvalKey: last.approvalKey };
      if (page === SESSION_GRANT_REVOKE_MAX_PAGES - 1) {
        // 最后一页仍有 lookahead 行：达到有界扫描上限，未检查的行保持不动。
        truncated = true;
      }
    }
    return { revoked, skipped, truncated };
  }

  /**
   * 该工具批准时是否会派生「本会话同参免审」（白名单准入，代码即策略）。
   *
   * R295-B：审批列表的只读投影面——判定口径与内部派生 `deriveSessionGrant`
   * 同源，委托导出函数，不在本服务内复制第二份白名单；不改 grant/deny 语义。
   */
  isSessionGrantEligible(toolName: string): boolean {
    return isSessionScopeEligible(toolName);
  }

  /**
   * 处置（批准/拒绝）。条件写钉住 status='pending'——终态竞争由数据库行锁
   * 仲裁，撞上的调用方收 APPROVAL_ALREADY_DECIDED（409）。
   * 返回 null = 单不存在；返回行 = 本次调用完成了处置。
   *
   * 谓词必须是 `status = 'pending'`（而不是「非 granted/denied」）：新增
   * `consumed` 后，否定式谓词会把**已执行过**的单重新翻回 granted，等于给
   * 一次副作用发第二张通行证。
   */
  async decide(
    approvalKey: string,
    decision: Extract<AgentApprovalStatus, "granted" | "denied">,
    decidedBy: string,
    /**
     * 显式人工决策种类（工作台 withdraw/deny/grant 用）。agent 主线既有调用
     * 不传 ⇒ 事件 payload 形状与 4 键契约逐字不变；撤回路径传 "withdraw"，
     * 让下游能在 status 同为 denied 时区分撤回与拒绝。
     */
    decisionKind?: ApprovalDecisionKind,
    /**
     * R295：派生开关。`deriveSessionGrant === false` 时**只批本次**，不派生
     * 会话级同参免审行；缺省 true（与改造前「granted 即派生」逐字等价）。
     * 仅在 `decision === "granted"` 时生效；deny 永不派生。
     *
     * W59-A2：`modifiedArgs` 为审批人批准时**行内改参**后的生效参数。非空时
     * 与 `status='granted'` 落进**同一条**条件 UPDATE——改参与批准不可分：
     * 否则并发下「A 改参、B 按原参批准」会让执行体读到 B 没有批过的参数。
     * 非空时不派生会话级同参免审行（派生行按原 argsDigest 命中，而改参后的
     * 调用摘要不同；若仍派生，之后原参重放会拿旧免审行绕过本次改参）。
     * 不传 / undefined = 存量行为逐字不变。
     */
    options?: {
      deriveSessionGrant?: boolean;
      modifiedArgs?: Record<string, unknown> | null;
    },
  ): Promise<AgentApproval | null> {
    // 时间戳**先算好再写库**：条件 UPDATE 与随后的 `approval_decided` 事件
    // 必须携带同一个时刻，否则「事件说 10:00批的、行说 10:01」每次取证都要解释。
    const decidedAt = new Date();
    const hasModifiedArgs =
      decision === "granted" &&
      options?.modifiedArgs !== undefined &&
      options?.modifiedArgs !== null;
    const updated = await this.approvals.update(
      { approvalKey, status: "pending" },
      {
        status: decision,
        decidedBy,
        decidedAt,
        ...(hasModifiedArgs ? { modifiedArgs: options?.modifiedArgs } : {}),
      },
    );
    if (!updated.affected) {
      const row = await this.findByKey(approvalKey);
      if (!row) return null;
      // 并发输家：**这里刻意不落事件**（库里什么都没变，见 emitDecision 的
      // 「为什么落点必须在 affected>0 之后」）。路径在此终止 = 结构性保证。
      throw new AppError("AGENT_APPROVAL_ALREADY_DECIDED", {
        approvalKey,
        status: row.status,
      });
    }
    const row = await this.findByKey(approvalKey);
    if (!row) return null;
    // S7-G1 第四阶段：**审批决定的事件写入点**。
    //
    // 位置的三条理由（缺一条就会造出假事实）：
    //   ① 在条件 UPDATE **命中之后**（`affected > 0`）——命中 0 行的并发输家
    //      已在上面 throw 出去，物理上不可能走到这里；
    //   ② 在**回读真实行之后**——`sessionId` 来自库里的那一行，而不是入参；
    //   ③ 在 `deriveSessionGrant` 之前——派生会话级授权是**内部实现细节**
    //      （`listForSession` 把它藏起来），它不该有自己的「审批决定」事实；
    //      而人这次决定本身必须在任何后续写库动作之前先落进事件流。
    await this.emitDecision(row.sessionId, {
      approvalKey: row.approvalKey,
      status: decision,
      decidedBy,
      decidedAt,
      decision: decisionKind,
    });
    // S1-C2：批准一张收敛操作的单时，**派生**一条会话级授权行。
    //
    // 为什么要"派生"而不是"把这行改成 scope=session"：源单必须照旧被 consume
    // 一次（一次点头 = 一次执行），会话级授权是**另一个**授权事实（本会话内
    // 同参免审），它有自己的行、自己的有效期、自己的一生。
    if (
      decision === "granted" &&
      !hasModifiedArgs &&
      options?.deriveSessionGrant !== false
    ) {
      await this.deriveSessionGrant(row);
    }
    return row;
  }

  /**
   * N17：**一句话审批**的处置入口（scoped + TTL + 指纹重算）。
   *
   * 与既有 `decide` 的分工：`decide` 是「已经知道要给 granted 还是 denied」的
   * 底层条件写；本方法多两步——
   *   ① `parseApprovalPhrase` 把整句短语解析成 `allow` / `deny` / `reset`；
   *   ② **处置前比对策略指纹**：行上记的是申请时的策略，调用方传入的是当前
   *      策略（`tool-executor` / controller 从权威 `AgentBoundaryService` 取值）。
   *      不一致（或行上没有指纹）⇒ 拒绝，且**不调用 decide**，库里不动。
   *
   * 为什么指纹比对放在 `decide` **之前**而不是之后：`decide` 一旦命中就把
   * pending 翻成 granted/denied（一次性消费），那之后再说「策略变了」已经
   * 太晚——状态已经变了，下一次来的人拿到的是 ALREADY_DECIDED，而不是
   * 「策略已变请重新申请」。fail-closed 必须在写之前。
   *
   * `reset` 是合法短语，但 once + TTL 模型下没有对应的授权动作：显式抛错，
   * 让「识别到但不支持」与「根本没识别」在错误码上可区分。
   *
   * 一次性消费由 `decide` 的条件写 `status='pending'` 保证：同一张单第二次
   * 调用会撞上 `AGENT_APPROVAL_ALREADY_DECIDED`（409），不产生第二份授权。
   */
  async decideByPhrase(
    approvalKey: string,
    phrase: string,
    decidedBy: string,
    policyFingerprint: string,
  ): Promise<AgentApproval | null> {
    const parsed = parseApprovalPhrase(phrase);
    if (!parsed) {
      throw new AppError("VALIDATION_FAILED", {
        detail:
          "无法识别的审批短语（仅接受 allow / allow once / 允许 / 批准 / deny / 拒绝 / reset）",
      });
    }
    if (parsed.kind === "reset") {
      throw new AppError("VALIDATION_FAILED", {
        detail:
          "reset 不对应一次性授权决策（无 all 永久授权）；请用 allow 或 deny 处置",
      });
    }

    const row = await this.findByKey(approvalKey);
    if (!row) {
      throw new AppError("AGENT_APPROVAL_NOT_FOUND", { approvalKey });
    }
    // 缺指纹（存量行）与指纹不一致同判：证不了「授权依据的策略没变」就拒。
    // 与 consume/findActiveSessionGrant 的 fail-closed 口径完全一致。
    if (!row.policyFingerprint || row.policyFingerprint !== policyFingerprint) {
      throw new AppError("VALIDATION_FAILED", {
        detail:
          `审批所依据的策略已变更（记录=${row.policyFingerprint ?? "NULL"}，` +
          `当前=${policyFingerprint}）——请用当前策略重新申请并审批`,
      });
    }

    return this.decide(
      approvalKey,
      parsed.kind === "allow" ? "granted" : "denied",
      decidedBy,
    );
  }

  /**
   * 落一条 `approval_decided`（**旁路**：永不抛出、失败只 warn）。
   *
   * ## 为什么落点必须在「条件 UPDATE 命中之后」
   *
   * `decide` 的谓词钉住 `status='pending'`：两个管理员同时处置同一张单时，
   * 命中 0 行的一方是**并发输家**——库里什么都没变（"结论只有一个，先到者赢"）。
   * 若在 UPDATE 之前（或无论命中与否）落事件，输家就会写出一条「批了」的事实，
   * 而库里是别人给的结论。后果不是「多一条日志」，而是**投影据此指挥模型**：
   * 「已获批准，请立即用完全相同的参数重提」——模型于是重提一次**并未获批**的
   * 副作用调用。事件说批了、库里没批，比缺一条事件坏得多。因此落点唯一：条件
   * UPDATE 返回 `affected > 0` 之后，且代码里没有第二条路径能到它。
   *
   * ## 为什么这条事件是「审批路径等价」的唯一前提
   *
   * 重放一条 `awaiting_approval` 调用时，模型看到的正文完全由审批单状态决定
   * （`replayedToolResult`：granted ⇒ 立即重提 / denied ⇒ 不得重试 / consumed
   * ⇒ 已执行过）。三句话改变的是模型的**下一个动作**。事件流此前没有任何一条
   * 承载这个事实 ⇒ 投影只能退回「等待人工审批」，与快照**语义相反**。补上这
   * 一条，投影才第一次拥有与快照同源的输入（而不是靠给投影塞一份快照）。
   *
   * 时间戳用调用方算好的同一个 `decidedAt`（与落库的那一列是同一时刻）。
   */
  private async emitDecision(
    sessionId: string,
    decision: {
      approvalKey: string;
      status: ApprovalDecidedStatus;
      decidedBy: string | null;
      decidedAt: Date;
      decision?: ApprovalDecisionKind;
    },
  ): Promise<void> {
    const sink = this.eventSink;
    // 端口未装配（单测直接 new / 裁剪部署）：静默跳过。旁路缺席不改变主链。
    if (!sink) return;
    try {
      await sink.tryAppendEvent(sessionId, {
        kind: "approval_decided",
        payload: buildApprovalDecidedPayload(decision),
      });
    } catch (err: unknown) {
      // `tryAppendEvent` 的契约是「永不抛出」，但端口是**外部实现**（由
      // session service 注册），本方法不能把这条契约当成自己进程内的保证——
      // 记账失败绝不能反向弄挂一次人工批准（纪律 2：事件是旁路）。
      this.logger.warn(
        `agent_events append failed (bypass — approval unaffected): ` +
          `session=${sessionId} kind=approval_decided key=${decision.approvalKey} — ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * 落一条 `status=consumed` 的 `approval_decided`（`consume` 命中之后）。
   *
   * 两处与 `decide` 不同，都是刻意的：
   *   · **需要一次回读**：`consume` 的谓词只吃 `approvalKey`，方法体内拿不到
   *     `sessionId`（事件必须落到**那个会话**的事件流里）。已有的一次
   *     `findByKey` 在**失败路径**上，不能复用；所以成功路径上多一次主键级
   *     SELECT。代价换来的是不改 `consume` 的既有布尔契约（既有调用方与单测
   *     的稳定面）。端口未装配时**连这一次查询都不发**。
   *   · `decidedBy: null`：领取由**执行体**发起，不是人的决定。真正的批准人
   *     在前一条 `status=granted` 的事件里（同一 `approvalKey`，seq 更小），
   *     投影/取证按 seq 往前找即可。把批准人抄进这一条会让「谁批的」与
   *     「谁领取的」混成一列，而 `decidedAt` 记的是**领取时刻**——两件事。
   *
   * 并发语义同 `decide`：只在 `affected > 0`（真的把 granted 改成了 consumed）
   * 之后落事件。命中 0 行 = 这张单已被别处领取 / 指纹已变（fail-closed），
   * 库里没变，事件也不能说变了。
   */
  private async emitConsumed(
    approvalKey: string,
    consumedAt: Date,
  ): Promise<void> {
    const sink = this.eventSink;
    if (!sink) return;
    try {
      const row = await this.approvals.findOne({
        where: { approvalKey },
        select: { sessionId: true },
      });
      if (!row) return;
      await sink.tryAppendEvent(row.sessionId, {
        kind: "approval_decided",
        payload: buildApprovalDecidedPayload({
          approvalKey,
          status: "consumed",
          decidedBy: null,
          decidedAt: consumedAt,
        }),
      });
    } catch (err: unknown) {
      this.logger.warn(
        `agent_events append failed (bypass — approval unaffected): ` +
          `kind=approval_decided key=${approvalKey} status=consumed — ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * 由一张**已批准**的一次性单派生会话级授权行（S1-C2 / R9）。
   *
   * 前置（任一不满足即**不派生**，fail-closed：宁可不免审，不可错免审）：
   *   ① 工具在 `SESSION_SCOPE_ELIGIBLE_TOOLS` 且不在排除清单（`sop_publish` /
   *      `update_task` 永久一次性）；
   *   ② 源单是 `scope='once'`（会话级行不派生会话级行）；
   *   ③ 源单有 `argsDigest`（否则无法表达"同参"，免审就成了"同工具免审"）；
   *   ④ 源单有 `policyFingerprint`（否则派生行永远过不了指纹比对，等于白建）；
   *   ⑤ 源单 `decidedBy` 非空（免审必须**有署名**——"谁批的"是这条授权的
   *      全部合法性来源）。
   *
   * 派生行携带：作用域=本会话（`scope='session'` + `sessionId`）、有效期
   * （`expiresAt` = now + `AGENT_APPROVAL_TTL_MS`）、谁批的（`decidedBy` 同源单）、
   * 策略指纹（**同源单**——不是"现在"的策略：这份授权的依据就是源单被批准时
   * 的那套策略；若策略已变，指纹在命中时自然对不上，授权立即失效）。
   *
   * 幂等：键是确定性的（`buildSessionGrantKey`），重复授予命中同一行并刷新
   * 有效期/署名（源单过期复活后再批，会话级授权必须跟着续期）。
   */
  private async deriveSessionGrant(row: AgentApproval): Promise<void> {
    if (!isSessionScopeEligible(row.toolName)) return;
    if (row.scope !== "once") return;
    if (!row.argsDigest) return;
    if (!row.policyFingerprint) return;
    if (!row.decidedBy) return;

    const approvalKey = buildSessionGrantKey(
      row.sessionId,
      row.toolName,
      row.argsDigest,
    );
    const decidedAt = row.decidedAt ?? new Date();
    const expiresAt = new Date(decidedAt.getTime() + AGENT_APPROVAL_TTL_MS);
    const reason =
      `会话级授权（派生自审批单 ${row.approvalKey}）：本会话内 ` +
      `${row.toolName} 同参免审，至 ${expiresAt.toISOString()} 或策略变更时失效`;

    try {
      await this.approvals.insert({
        approvalKey,
        sessionId: row.sessionId,
        toolName: row.toolName,
        reason,
        argsDigest: row.argsDigest,
        preview: row.preview,
        status: "granted",
        scope: "session",
        decidedBy: row.decidedBy,
        decidedAt,
        policyFingerprint: row.policyFingerprint,
        expiresAt,
      });
      this.logger.log(
        `Agent session grant derived: session=${row.sessionId} tool=${row.toolName} ` +
          `from=${row.approvalKey} grant=${approvalKey}`,
      );
    } catch (err: unknown) {
      // 23505 = 这张会话级授权已存在（源单过期复活后又批了一次）：条件写续期，
      // 而不是当成失败——**已存在的授权行**是事实，过期了才需要续。
      //
      // R9：**按约束名归因** —— 只有撞 `UQ_agent_approvals_approvalKey` 才续期。
      // 撞**别的**唯一索引时走下面的降级分支（warn + return，**不续期**）：
      // 给它续期等于**给一张本不该续期的授权续期** ⇒ 免审窗口被错误延长
      // ⇒ **安全后果比路径③更重**（R5 结论）。
      // `unknown`（读不到约束名）**维持原行为**（照旧续期）。
      const isUnique = isOwnUniqueViolation(
        err,
        AGENT_UNIQUE_CONSTRAINTS.approvalKey,
      );
      if (!isUnique) {
        // 派生失败**不能**让人的批准失败：源单已经 granted（这是主事实），
        // 会话级授权只是"下一次同参免审"的优化。降级是安全的（下次仍要人批）。
        this.logger.warn(
          `Agent session grant derivation failed (approval kept): session=${row.sessionId} ` +
            `tool=${row.toolName} — ${err instanceof Error ? err.message : String(err)}`,
        );
        return;
      }
      await this.approvals.update(
        { approvalKey, scope: "session" },
        {
          status: "granted",
          decidedBy: row.decidedBy,
          decidedAt,
          expiresAt,
          policyFingerprint: row.policyFingerprint,
        },
      );
    }
  }

  /**
   * 找一条**当前有效**的会话级授权（S1-C2 的三项校验）。
   *
   *   ① **目标一致**：`(sessionId, toolName, argsDigest)` 全等 —— 「同会话、同工具、
   *      同参数」。作用域=本会话由此天然成立（换会话查不到 ⇒ 跨会话不生效）。
   *   ② **策略指纹一致**：与**当前**策略指纹相等。策略一收紧，旧会话级授权
   *      立即失效（这是 N3 与 S1-C2 的耦合点）。
   *   ③ **未过期**：`expiresAt > now`。
   *
   * 三道都是**查询谓词**而不是"取回来再判断"：过期/失效的行根本不该离开数据库，
   * 否则调用方很容易漏判其中一条。`policyFingerprint` 为 null（读不到当前策略）
   * 时直接返回 null —— fail-closed：证不了策略没变，就不免审。
   *
   * 另外再按白名单过滤一次（`isSessionScopeEligible`）：即便库里有人手工塞了一行
   * `sop_publish` 的会话级授权（或历史数据/别处的 bug 造出来的），执行体也
   * **不会**因此免审——白名单是准入，不是"插入即生效"。
   */
  async findActiveSessionGrant(input: {
    sessionId: string;
    toolName: string;
    argsDigest: string;
    policyFingerprint: string | null;
    now?: Date;
  }): Promise<AgentApproval | null> {
    if (!isSessionScopeEligible(input.toolName)) return null;
    if (!input.policyFingerprint) return null;
    if (!input.argsDigest) return null;
    const now = input.now ?? new Date();
    const row = await this.approvals.findOne({
      where: {
        sessionId: input.sessionId,
        toolName: input.toolName,
        argsDigest: input.argsDigest,
        scope: "session",
        status: "granted",
        policyFingerprint: input.policyFingerprint,
        expiresAt: MoreThan(now),
        // R298-A：已撤销的派生行不再命中准入（与 listActiveSessionGrants 同谓词；
        // 显式 IsNull 防历史脏行，不改上面三项校验的语义）。
        revokedAt: IsNull(),
      },
      order: { expiresAt: "DESC" },
    });
    return row ?? null;
  }

  /**
   * 会话被中止时收口本会话仍 pending 的审批单（`finish(..., "aborted")`
   * 命中后由 `AgentSessionService` 调用）。
   *
   * 与 `expireStalePending` 的区别：不按 TTL，只按 sessionId。条件写钉住
   * `status='pending'`：与人工 grant/deny 并发时由数据库行锁决出唯一赢家，
   * 已 granted/denied/consumed 的单绝不会被覆盖。`decidedBy` 用系统 actor
   * `system:session-aborted`（与 TTL 扫描的 `system:approval-ttl` 区分，审计
   * 能看出是「会话被中止」而不是「没人处理超时」）。
   *
   * 返回真正命中的 approvalKey 列表，供调用方把关联的 awaiting_approval
   * 台账行一并 settle。幂等：重复调用命中 0 行。
   */
  async expirePendingForSession(
    sessionId: string,
    decidedBy = "system:session-aborted",
    now: Date = new Date(),
  ): Promise<{ expired: number; approvalKeys: string[] }> {
    const result = await this.approvals
      .createQueryBuilder()
      .update(AgentApproval)
      .set({ status: "expired", decidedBy, decidedAt: now })
      .where('"sessionId" = :sessionId', { sessionId })
      .andWhere('"status" = :pending', { pending: "pending" })
      .returning(["approvalKey"])
      .execute();
    const rows = (result.raw ?? []) as Array<{ approvalKey?: string }>;
    const approvalKeys = rows
      .map((row) => row.approvalKey)
      .filter((key): key is string => typeof key === "string");
    if (approvalKeys.length > 0) {
      return { expired: approvalKeys.length, approvalKeys };
    }
    const affected = result.affected ?? 0;
    if (affected === 0) return { expired: 0, approvalKeys: [] };
    // 驱动不回 RETURNING 行时的降级：按本次写入的 actor 回读。可能包含更早
    // 同一 actor 已收口的行；调用方 settle 只命中 awaiting_approval，重复为 0。
    const fallback = await this.approvals.find({
      where: { sessionId, status: "expired", decidedBy },
      select: { approvalKey: true },
    });
    return {
      expired: affected,
      approvalKeys: fallback.map((row) => row.approvalKey),
    };
  }

  /**
   * 把超过 TTL 的 pending 单标成 `expired`（维护扫描调用）。
   *
   * 条件写钉住 `status='pending'`：与人工批准/拒绝并发时先到者赢，没抢到的
   * 那张不会把 granted/denied 覆盖成 expired。返回受影响的会话 id 去重集合，
   * 供调用方收敛仍挂在 waiting_input 的会话。
   */
  async expireStalePending(
    cutoff: Date,
    now: Date = new Date(),
  ): Promise<{ expired: number; sessionIds: string[] }> {
    // R6：**一条语句**收口整批，而不是「先 find 再逐行 update」。
    //
    // 旧实现是教科书式的 N+1：`find` 出 W 张陈旧单，然后**串行**发 W 条
    // `UPDATE … WHERE id = $1 AND status = 'pending'`。这条路径挂在每 5 分钟一次的
    // cron 上（`sweepStaleApprovals`），而陈旧单的宽度由**没人处置的审批**决定——
    // 一次事故里待批单积压到几百张，就是几百次串行往返，且全部发生在 cron 拍上。
    //
    // 现在：`WHERE id IN (…) AND status = 'pending'` 一次 UPDATE + `RETURNING`
    // 直接拿回**真正命中**的行（`id` + `sessionId`）。语句数从 W 降到 1，而
    // 语义**一字未改**：
    //   · 条件写仍然钉住 `status='pending'` —— 与人工 grant/deny 并发时先到者赢，
    //     `RETURNING` 只会回被本次改成 expired 的行，没抢到的不会出现在结果里
    //     （等价于旧实现的 `res.affected` 判断）；
    //   · 返回的 `sessionIds` 仍是**命中行**的去重集合，不是「扫描到的」集合——
    //     这点很关键：把没抢到的会话也算进去，会让调用方去收敛一个刚刚被人批准的
    //     会话（正是 PK-19 三要素里第 ③ 条要防的误杀）。
    //
    // 为什么用 QueryBuilder 而不是 `repo.update(...).returning(...)`：
    // Repository.update 的返回值没有 returning 通道（TypeORM 1.x 的
    // `UpdateResult.raw` 只在 QueryBuilder 链上被填充）。同款先例见
    // `task/execution-terminal.ts` 的终态条件写。
    // R9-FIX（P2）：扫描必须有上限。此前 `find` 无 `take` ⇒ 陈旧单宽度由事故
    // 宽度决定，且整批 id 会一次性灌进下面的 UPDATE。
    //
    // 取 1000 的理由（与 `sweepStaleRunning` 的 `take: 1000`、
    // `agent-backlog.service.ts` 的同款纪律对齐）：cron 每 5 分钟一拍，1000 张/
    // 拍 = 12 万张/天，远超任何真实积压；单拍工作量有界（一次 UPDATE + 至多
    // 1000 次会话收敛读），不会把 cron 拍拖成分钟级。剩下的陈旧单**不会丢**：
    // 下一拍继续扫（`createdAt` 是单调的，先扫到的必是最老的，不会饿死新单）。
    const stale = await this.approvals.find({
      where: { status: "pending", createdAt: LessThan(cutoff) },
      select: { id: true, sessionId: true },
      order: { createdAt: "ASC" },
      take: EXPIRE_STALE_PENDING_SCAN_CAP,
    });
    if (stale.length === 0) return { expired: 0, sessionIds: [] };

    // R9-FIX（P2）：`IN (:...ids)` 会把 W 张单展开成 W 个绑定参数，PG 扩展协议的
    // 上限是 65535（实测 65535 OK / 65536 FAIL）⇒ 积压超过 6.5 万张时整批 UPDATE
    // 被拒，**陈旧单永不过期**，会话永久 `waiting_input`（正是 PK-19 要消灭的
    // 死状态）。改 `= ANY(:ids::uuid[])`：整批 id 是**一个**数组参数，参数个数
    // 恒为 5（status/decidedBy/decidedAt + ids 数组 + pending 谓词），与 W 无关。
    // 配合上面的 `take`，这里的宽度已被 1000 钉死——两道防线都留着：`take` 限
    // 单拍工作量，`ANY` 保证「即便有人调大 cap 也不会踩 PG 的参数上限」。
    //
    // 语义等价（NULL 处理逐项核对）：
    //   · `"id"` 是 NOT NULL 主键 ⇒ 「列值为 NULL」分支不可达；
    //   · ids 里混入 NULL：`IN (a,NULL)` 与 `= ANY(ARRAY[a,NULL])` 都是「命中 a
    //     时 TRUE，否则 NULL」⇒ WHERE 只认 TRUE，过滤结果一致；
    //   · 空数组：`IN ()` 语法错误、`= ANY(ARRAY[]::uuid[])` 为 FALSE——上方
    //     `stale.length === 0` 已提前返回，此差异不可达。
    //   · 条件写语义不变：仍钉住 `"status" = 'pending'`，与人工 grant/deny 并发时
    //     先到者赢，`RETURNING` 只回本次真正改掉的行。
    const result = await this.approvals
      .createQueryBuilder()
      .update(AgentApproval)
      .set({
        status: "expired",
        decidedBy: "system:approval-ttl",
        decidedAt: now,
      })
      .where('"id" = ANY(:ids::uuid[])', { ids: stale.map((row) => row.id) })
      .andWhere('"status" = :pending', { pending: "pending" })
      .returning(["id", "sessionId"])
      .execute();

    const rows = (result.raw ?? []) as Array<{
      id?: string;
      sessionId?: string;
    }>;
    const sessionIds = new Set<string>();
    for (const row of rows) {
      if (typeof row.sessionId === "string") sessionIds.add(row.sessionId);
    }
    // `affected` 与 RETURNING 行数应当一致；驱动不返回 raw 时以 affected 为准。
    const expired = rows.length > 0 ? rows.length : (result.affected ?? 0);
    if (rows.length === 0 && expired > 0) {
      // **降级路径**：驱动没回 RETURNING 行（PG 之外的驱动 / 替身只建模 affected）。
      // 此时退回「扫描到的会话集合」——方向是**宁可多收敛一个、不可漏收敛**：
      // 漏收敛的后果是会话永久 waiting_input，而审批单已经被本次改成 expired，
      // 下一拍再也扫不到它（PK-19 要消灭的正是这个死状态）。
      // 多收敛的代价被调用方兜住：`sweepStaleApprovals` 对每个 sessionId 重新读行，
      // 逐条要求「仍 waiting_input + waitingFor 是审批 + 已无 pending 单」三要素，
      // 任何一条不成立就跳过——所以这里放宽不会误杀刚被人工批准/澄清中的会话。
      for (const row of stale) {
        if (typeof row.sessionId === "string") sessionIds.add(row.sessionId);
      }
    }
    return { expired, sessionIds: [...sessionIds] };
  }

  /**
   * 会话还有没有未处置的审批单（resume 前置校验用）。
   *
   * 默认只看 pending（既有调用方语义不变）。`includeGranted=true` 时委托
   * `hasPendingOrGrantedForSession`：把 granted 未 consume 的 once 单也算作
   * 「还在等」（审批 TTL sweep 的跳过判据，与 30 天 sweep 同口径）。
   */
  async hasPendingForSession(
    sessionId: string,
    includeGranted = false,
  ): Promise<boolean> {
    if (includeGranted) return this.hasPendingOrGrantedForSession(sessionId);
    const pending = await this.approvals.find({
      where: { sessionId, status: "pending" },
      take: 1,
    });
    return pending.length > 0;
  }

  /**
   * 会话是否有一张**已批准、尚未被 consume** 的人工审批单等待恢复消费
   * （R296 granted 丢失唤醒补偿的 wakeup probe 判据）。
   *
   * 谓词钉死 `scope='once'` + `status='granted'`：
   *   · `scope='once'`——会话级授权（`scope='session'`）是已批单派生的**内部
   *     实现细节**，不是「谁点了批准」，不能算进来（照抄 `listForSession`
   *     的纪律；只凭它误 resume 会把无人工批准的会话往前推）。
   *   · `status='granted'`——已领取的 `consumed` 单不再需要恢复；`pending`
   *     由 `hasPendingForSession` 单独管。
   *
   * 与紧邻的 `hasPendingOrGrantedForSession`（sweep 跳过判据，pending+granted）
   * 语义不重叠：那个回答「会话是否还在等人处置」，本方法回答「是否确实有
   * 一张待消费的 granted 单可供补偿入队」。
   */
  async hasGrantAwaitingResumeForSession(sessionId: string): Promise<boolean> {
    const pending = await this.approvals.find({
      where: { sessionId, scope: "once", status: "granted" },
      take: 1,
    });
    return pending.length > 0;
  }

  /**
   * 周期补唤醒候选：存在「已批准、超过静默窗仍未被 consume」的 once 单的会话
   * （按 decidedAt 升序、有界 take，去重返回 sessionId）。
   *
   * 从 `agent_approvals` 反查而不是扫全量 waiting_input：waiting_input 还包含
   * 澄清/自动续跑等无关等待，且会话表无 (status, waitingFor) 复合索引；
   * `decidedAt < cutoff` 直接实现静默窗，刚批准、正排队恢复的会话不会进入
   * 候选。`decidedAt IS NULL` 的存量 granted 行回落到 `createdAt` 判定，
   * 避免这类行永久漏扫。
   */
  async listStaleGrantedSessionIds(
    now: Date = new Date(),
    quietMs: number = AGENT_GRANTED_WAKEUP_QUIET_MS,
    limit: number = AGENT_GRANTED_WAKEUP_SCAN_CAP,
  ): Promise<string[]> {
    const cutoff = new Date(now.getTime() - quietMs);
    const rows = await this.approvals.find({
      where: [
        { status: "granted", scope: "once", decidedAt: LessThan(cutoff) },
        {
          status: "granted",
          scope: "once",
          decidedAt: IsNull(),
          createdAt: LessThan(cutoff),
        },
      ],
      select: { sessionId: true },
      order: { decidedAt: "ASC" },
      take: limit,
    });
    const ids = new Set<string>();
    for (const row of rows) if (row.sessionId) ids.add(row.sessionId);
    return [...ids];
  }

  /**
   * 会话是否还挂着**需要人工处置的**审批单（waiting_input sweep 的跳过判据）。
   *
   * `pending` 尚未被批准；`granted` 已批准但尚未被 consume——两者都意味着会话
   * 的等待尚未结束（R296 竞态会让 granted 单挂在 waiting_input 上），不能收敛。
   * `consumed` / `denied` / `expired` 都已终局，不拦。
   *
   * 只看 `scope:"once"`：会话级授权行（`scope:"session"`）是批准时系统派生的
   * 内部免审实现，不代表有人正在处置；把它算进来会让 once 单已终局的
   * waiting_input 会话被永久跳过。
   */
  async hasPendingOrGrantedForSession(sessionId: string): Promise<boolean> {
    const open = await this.approvals.find({
      where: {
        sessionId,
        scope: "once",
        status: In(["pending", "granted"]),
      },
      take: 1,
    });
    return open.length > 0;
  }

  /**
   * **领取**一张已批准的审批单（granted → consumed，条件写）。
   *
   * 为什么必须先领取再执行：批准是「放行一次」，不是「长期开闸」。若只看
   * `status === 'granted'` 就放行，同一会话后续任何同参调用（甚至模型刷循环）
   * 都会无限复用这一次点头——审批从门退化成通知。
   *
   * 为什么在**副作用之前**领取：领取成功才允许执行；反过来（先执行再领取）
   * 并发下会出现「两次执行、一次领取」，副作用双份。领取失败 = 已被别处用掉，
   * 调用方必须按拒绝处理（fail-closed）。
   *
   * ## N3（R8）：领取前比对**策略指纹**——并且比对发生在 SQL 谓词里
   *
   * 谓词 = `approvalKey ∧ status='granted' ∧ scope='once' ∧ policyFingerprint = 当前`：
   *   · 指纹不一致 ⇒ 命中 0 行 ⇒ 领取失败 ⇒ 调用方按拒绝处理（fail-closed）。
   *     这正是"策略收紧 ⇒ 旧授权不再放行"的**执行点**；策略不变 ⇒ 相等 ⇒ 照常。
   *   · 比对放在谓词里而不是"先 SELECT 再 UPDATE"：ADR-026 规则 4 要求状态写入
   *     在 DB 层原子求值，否则"读到的指纹"与"写下去的状态"之间有一个可被
   *     策略变更穿过的窗口。
   *   · `currentPolicyFingerprint` 为 null（当前策略读不到）⇒ **直接不发 UPDATE**、
   *     返回 false。`policyFingerprint = NULL` 在 SQL 里永不相等，就算发出去
   *     也必然 0 行；显式早退只是让日志能写清理由。
   *   · `scope='once'` 进谓词：会话级授权行（S1-C2）**永不**被领取——它是可反复
   *     命中的常驻授权，被 consume 掉就等于"用一次就没了"。
   *
   * @param currentPolicyFingerprint 当前生效策略的指纹（null = 读不到 ⇒ fail-closed）
   * @returns true = 本次调用持有这张单的执行权
   */
  async consume(
    approvalKey: string,
    currentPolicyFingerprint: string | null,
  ): Promise<boolean> {
    if (!currentPolicyFingerprint) {
      // 策略指纹读不到 ⇒ fail-closed（R8 / 纪律 4）：证不了授权依据没变，
      // 就不放行。宁可让管理员重新点一次，也不放行一份"不知道依据哪套策略"
      // 的授权。
      this.logger.warn(
        `Agent approval consume refused (policy fingerprint unreadable): ` +
          `approval=${approvalKey} — fail-closed`,
      );
      return false;
    }
    // 领取时刻先算好再写库：与 `decide` 同理，事件里的 `decidedAt` 必须与
    // `agent_approvals.consumedAt` 是**同一个时刻**（否则取证要人工解释两次写）。
    const consumedAt = new Date();
    const updated = await this.approvals.update(
      {
        approvalKey,
        status: "granted",
        scope: "once",
        // 指纹进 WHERE：策略变了就在这里命中 0 行（原子，无 TOCTOU 窗口）。
        // 存量行该列为 NULL ⇒ 与任何指纹都不相等 ⇒ 同样 fail-closed。
        policyFingerprint: currentPolicyFingerprint,
      },
      // consumedAt 与状态同一条 UPDATE 落：分成两次写会出现「状态已 consumed、
      // 时刻为空」的窗口，而那正是审计要区分的「批准了但没执行」。
      { status: "consumed", consumedAt },
    );
    if ((updated.affected ?? 0) > 0) {
      // S7-G1 第四阶段：**领取的事件写入点**——同样只在条件 UPDATE 命中后。
      // 命中 0 行（已被别处领取 / 指纹已变）时库里没变，事件也不能说变了。
      // 事件里 status/granted→consumed 是审批路径上的第三种形态；快照文案
      // 「【已执行】…请勿重复提交」只吃 approvalKey，但事件不带它的话，投影
      // 会退回「等待人工审批」——那会让模型重提一次已经被用掉的批准单。
      await this.emitConsumed(approvalKey, consumedAt);
      return true;
    }

    // 命中 0 行有三种可能，必须**分开**报告（否则运维只能看到一句"已被用掉"，
    // 而真实原因是策略变了，会去查并发、查错了方向）。
    const row = await this.findByKey(approvalKey);
    if (row && row.status === "granted") {
      this.logger.warn(
        `Agent approval consume refused (policy fingerprint changed): ` +
          `approval=${approvalKey} recorded=${row.policyFingerprint ?? "NULL"} ` +
          `current=${currentPolicyFingerprint} — fail-closed`,
      );
    }
    return false;
  }

  /**
   * 领取失败的**可断言理由**（N3）：给执行体写"为什么没放行"的文案用。
   *
   * 为什么单独一个只读方法，而不是让 `consume` 返回对象：`consume` 的布尔契约
   * 是既有调用方（含既有单测）的稳定面；而"失败原因"只在**失败之后**才需要，
   * 多一次只在异常路径上发生的只读查询，比改契约便宜。
   *
   * R3：判据已提成纯函数 `explainConsumeFailureFromRow()`；本方法保留为
   * 「查行 → 调纯函数」的薄壳，**签名与三态语义逐字不变**（`missing` 仍只在
   * 查库路径产生）。
   *
   * 返回值：
   *   · `policy_changed` —— 行存在且仍 granted，但记录的指纹与当前不一致/缺失
   *   · `not_granted`    —— 行不是 granted（已被别处领取 / 被拒 / 过期）
   *   · `missing`        —— 行不存在
   */
  async explainConsumeFailure(
    approvalKey: string,
    currentPolicyFingerprint: string | null,
  ): Promise<ConsumeFailureReason> {
    return explainConsumeFailureFromRow(
      await this.findByKey(approvalKey),
      currentPolicyFingerprint,
    );
  }

  /**
   * Wave 60 · R16 净室：**审批结算结果的幂等重推**（结果可靠重推的最小面）。
   *
   * 场景：`approval_decided` 事件是旁路写入（`emitDecision` / `emitConsumed` 失败
   * 只 warn、进程在写库后崩溃也会丢这一条）。客户端重连按 seq 重放事件时，缺了
   * 这条就会把「已批准 / 已拒绝 / 已执行」的调用投影回「等待人工审批」——模型据此
   * 重提已结算的调用。本方法给已结算审批单一次**按需补发**的机会：读行 → 按
   * (sessionId, approvalKey, status) 查 `agent_events` 是否已有同事实的事件 →
   * 已有则 no-op，缺失才经事件端口补写。
   *
   * ## 幂等边界
   *   · 查重键 = `sessionId + payload.approvalKey + payload.status`：同一张单的同一种
   *     结算态只允许一条 `approval_decided`；重复调用返回 `already_present`（带 seq）；
   *   · 只处理三种「决定态」（granted / denied / consumed）——pending / expired /
   *     revoked 不进 `approval_decided` 白名单（与 `ApprovalDecidedStatus` 同源），
   *     直接 skipped；
   *   · 事件端口缺席 / 无法查询事件表（如单测替身没有 manager.query）/ 写失败：
   *     一律 skipped，**不抛**（旁路纪律，不反向弄挂主链）。
   *
   * @returns repushed（补写成功，带 seq）/ already_present（已有，不重复写）/ skipped
   */
  async repushDecision(
    approvalKey: string,
  ): Promise<ApprovalDecisionRepushResult> {
    const row = await this.findByKey(approvalKey);
    if (!row) return { outcome: "skipped", reason: "missing" };
    if (
      row.status !== "granted" &&
      row.status !== "denied" &&
      row.status !== "consumed"
    ) {
      return { outcome: "skipped", reason: `not_decidable:${row.status}` };
    }
    const sink = this.eventSink;
    if (!sink) return { outcome: "skipped", reason: "no_sink" };
    const manager = (
      this.approvals as unknown as {
        manager?: {
          query?: (
            sql: string,
            params?: unknown[],
          ) => Promise<Array<{ seq?: number | string }>>;
        };
      }
    ).manager;
    if (!manager || typeof manager.query !== "function") {
      return { outcome: "skipped", reason: "no_event_query" };
    }
    let existing: Array<{ seq?: number | string }>;
    try {
      existing = await manager.query(
        `SELECT "seq" FROM "agent_events" WHERE "sessionId" = $1::uuid AND "kind" = 'approval_decided' AND "payload"->>'approvalKey' = $2 AND "payload"->>'status' = $3 ORDER BY "seq" ASC LIMIT 1`,
        [row.sessionId, approvalKey, row.status],
      );
    } catch (err: unknown) {
      this.logger.warn(
        `agent approval decision repush lookup failed (skipped): key=${approvalKey} — ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
      return { outcome: "skipped", reason: "lookup_failed" };
    }
    if (Array.isArray(existing) && existing.length > 0) {
      const seq = Number(existing[0].seq);
      return {
        outcome: "already_present",
        seq: Number.isFinite(seq) && seq > 0 ? seq : null,
      };
    }
    const decidedAt =
      row.status === "consumed"
        ? (row.consumedAt ?? row.decidedAt ?? row.createdAt ?? new Date())
        : (row.decidedAt ?? row.createdAt ?? new Date());
    try {
      const seq = await sink.tryAppendEvent(row.sessionId, {
        kind: "approval_decided",
        payload: buildApprovalDecidedPayload({
          approvalKey,
          status: row.status,
          decidedBy: row.status === "consumed" ? null : (row.decidedBy ?? null),
          decidedAt,
        }),
      });
      if (seq === null) return { outcome: "skipped", reason: "append_failed" };
      this.logger.log(
        `Agent approval decision repushed: key=${approvalKey} status=${row.status} seq=${seq}`,
      );
      return { outcome: "repushed", seq };
    } catch (err: unknown) {
      this.logger.warn(
        `agent approval decision repush failed (bypass): key=${approvalKey} — ` +
          `${err instanceof Error ? err.message : String(err)}`,
      );
      return { outcome: "skipped", reason: "append_failed" };
    }
  }
}

/**
 * 规范化 JSON：对象键排序（递归）、数组保序、undefined 掉键。
 *
 * 只为「同参重试命中同一审批键」服务——不做通用序列化器，因此不处理
 * Date/Buffer 等特殊类型（工具参数来自 JSON.parse，本来就只有 JSON 类型）。
 *
 * 深度钳位（防线前移）：buildKey 在**边界闸门的深度闸之前**执行——工具参数
 * 来自 LLM，`[[[…]]]` 在字符预算内可嵌数万层，无界递归会在这里先爆栈
 * （RangeError 逃出 tool-executor → 运行时循环无兜底 → 会话永久卡 running）。
 * 超深部分截断为稳定占位串：两个不同深载荷可能得到同键，但它们必然被
 * boundary 的 MAX_SCAN_DEPTH 拒绝（buildKey 之后、任何副作用之前），
 * 键碰撞不可达。合法工具参数都是两三层 schema，钳位不影响任何真实调用。
 */
const CANONICAL_MAX_DEPTH = 64;

/**
 * 被批对象的参数摘要（S1-C3）= `sha256(canonicalJson(args))` 的 64 位 hex。
 *
 * 与 `buildKey` **共用同一份 `canonicalJson`**：键是
 * `apr-<sessionId>-<sha256(toolName|规范化参数) 前 16 位>`，本摘要只去掉
 * `sessionId`/`toolName` 两个维度并保留完整 64 位——因此「同一 approvalKey
 * ⇒ 同一 argsDigest」（反之不成立，键只有 16 位前缀且混入了工具名）。
 *
 * 和 buildKey 一样不处理 Date/Buffer（工具参数来自 `JSON.parse`），并复用同一
 * 深度钳位：本函数在 `tool-executor` 里位于边界闸门的深度闸之前，无界递归同样
 * 会先爆栈。**不要**另写一份规范化——两份口径一旦漂移，「批的就是这次调用」
 * 这个对账锚点就 silently 失效。
 */
export function computeApprovalArgsDigest(
  args: Record<string, unknown> | null,
): string {
  return createHash("sha256").update(canonicalJson(args)).digest("hex");
}

export function canonicalJson(value: unknown, depth = 0): string {
  if (depth > CANONICAL_MAX_DEPTH) return '"[DEEP_NESTED]"';
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalJson(v, depth + 1)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v, depth + 1)}`)
    .join(",")}}`;
}
