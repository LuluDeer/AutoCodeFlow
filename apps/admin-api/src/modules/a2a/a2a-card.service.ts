import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, Repository } from "typeorm";

import { Capability } from "../capability/entities/capability.entity";
import { parseQuota } from "../employee/employee-quota.util";
import {
  A2A_AUTH_SCHEMES,
  A2A_ENDPOINTS,
  A2A_EVENT_ENVELOPE_VERSION,
  A2A_PROTOCOL_VERSION,
  A2A_SUPPORTED_PROTOCOL_VERSIONS,
} from "./a2a.constants";
import { A2A_TASK_STATES } from "./a2a-state.util";
import { A2aEmployeeAccessService } from "./a2a-employee-access.service";
import type {
  A2aAgentCardDto,
  A2aAgentSkillDto,
  A2aDiscoveryCardDto,
} from "./dto/a2a-task.dto";

/** 对外稳定错误语义：`code → {status, retryable}`（§5.5 的实现形态）。 */
export const A2A_ERROR_SEMANTICS: Readonly<
  Record<string, { status: number; retryable: boolean }>
> = Object.freeze({
  // 401：凭据不存在 / 已吊销 / 已过期 / 属主失效——同码，不留枚举口。
  API_KEY_INVALID: { status: 401, retryable: false },
  // 403：凭据有效但缺能力词（可区分于 401，这是**刻意**的）。
  API_KEY_SCOPE_DENIED: { status: 403, retryable: false },
  A2A_UNSUPPORTED_PROTOCOL_VERSION: { status: 400, retryable: false },
  A2A_TASK_NOT_FOUND: { status: 404, retryable: false },
  A2A_IDEMPOTENCY_CONFLICT: { status: 409, retryable: false },
  EMPLOYEE_NOT_FOUND: { status: 404, retryable: false },
  EMPLOYEE_NOT_PUBLISHED: { status: 409, retryable: false },
  EMPLOYEE_GRANT_MISSING: { status: 403, retryable: false },
  EMPLOYEE_NO_EFFECTIVE_CAPABILITY: { status: 403, retryable: false },
  EMPLOYEE_QUOTA_EXCEEDED: { status: 429, retryable: false },
  EMPLOYEE_BUDGET_EXHAUSTED: { status: 409, retryable: false },
  WORK_ITEM_STATE_INVALID: { status: 409, retryable: false },
  RESOURCE_LEASE_FENCED: { status: 409, retryable: false },
  // 唯一可重试：依赖不可用（Redis / 队列 / PG 瞬时问题）。
  DEPENDENCY_UNAVAILABLE: { status: 503, retryable: true },
  VALIDATION_FAILED: { status: 400, retryable: false },
});

/** 对外承诺的操作（稳定词，卡片里逐条列出）。 */
const A2A_OPERATIONS: readonly string[] = [
  "createTask",
  "getTask",
  "cancelTask",
  "getAgentCard",
];

/** 岗位描述在卡片上的截断长度（persona_prompt 可能上千字）。 */
const DESCRIPTION_MAX = 400;

/**
 * Agent Card 服务（R38 · P0-3）：发现面与员工能力卡。
 *
 * ## 不泄漏内部实现（§P0-3 风险条）
 *
 * 卡片只输出**对外承诺**的东西：协议版本、我们支持的 4 个操作、认证方案、状态
 * 词表、错误语义。**不输出**：内部路由全表、工具名、能力全集、其他员工的 id、
 * 未发布版本、任何内部 id 前缀。组织级卡片完全不含数据库内容——它是常量，
 * 因此也不可能被「顺手 JOIN 出来」。
 *
 * ## 员工卡片的可见范围 = `已发布 ∧ 我有 active 授权`
 *
 * 与工位目录同一口径（`a2a-employee-access.service`）。能力只列 `E ∩ G`，
 * 且只给 `Capability.key` + 标签：key 是业务语义（`browser` / `filesystem` 一类），
 * 不是底层工具名——暴露工具名等于把治理白名单画在墙上。
 */
@Injectable()
export class A2aCardService {
  constructor(
    private readonly access: A2aEmployeeAccessService,
    @InjectRepository(Capability)
    private readonly capabilities: Repository<Capability>,
  ) {}

  /**
   * 组织级发现卡（无需鉴权、无数据库读）。
   *
   * `delivery.webhook=false` 是**故意**写死的诚实声明：订阅（P0-2）尚未落地，
   * 若此处写 true，调用方会去等一个永远不来的回调。
   */
  discoveryCard(): A2aDiscoveryCardDto {
    return {
      protocolVersion: A2A_PROTOCOL_VERSION,
      supportedProtocolVersions: [...A2A_SUPPORTED_PROTOCOL_VERSIONS],
      service: {
        name: "AutoCodeFlow",
        description:
          "数字员工控制面：把一件活派给某个已发布员工，拿回一个可轮询、可取消的任务句柄",
      },
      endpoints: { ...A2A_ENDPOINTS },
      authSchemes: A2A_AUTH_SCHEMES,
      eventEnvelopeVersion: A2A_EVENT_ENVELOPE_VERSION,
      operations: [...A2A_OPERATIONS],
      states: [...A2A_TASK_STATES],
      delivery: {
        polling: true,
        pollingHint:
          "GET {getTask} 为 O(1) 读；建议 2~5s 退避，terminal=true 即停止",
        webhook: false,
        webhookReason:
          "回调订阅（事件目录 + HMAC 投递）属下一切片，本版本不提供；请用轮询",
        streaming: false,
        idempotency:
          "同一 API Key + 同一 idempotencyKey 只产生一条任务；同键不同体返回 409",
      },
      errors: JSON.parse(JSON.stringify(A2A_ERROR_SEMANTICS)) as Record<
        string,
        { status: number; retryable: boolean }
      >,
    };
  }

  /**
   * 员工能力卡（需鉴权：`a2a:task:read`）。
   *
   * 能力标签取不到（能力键在 `capability` 表里已不存在）时用 key 本身兜底：
   * 这是**读面**，宁可能看到原始键，也不能因为一条脏数据让外部连发现都失败。
   */
  async employeeCard(
    employeeId: string,
    callerUserId: number,
  ): Promise<A2aAgentCardDto> {
    const authorized = await this.access.requireAuthorized(
      employeeId,
      callerUserId,
    );
    const skills = await this.describeSkills(authorized.effectiveCapabilities);
    const quota = parseQuota(authorized.grant.quota ?? null);
    return {
      employeeId: authorized.employee.id,
      name: authorized.employee.name,
      title: authorized.employee.title,
      description: summarizeDescription(authorized.version.personaPrompt),
      version: authorized.version.version,
      capabilities: skills,
      limits: {
        dailyRuns: quota.dailyRuns,
        monthlyRuns: quota.monthlyRuns,
        maxActive: quota.maxActive,
      },
      protocolVersion: A2A_PROTOCOL_VERSION,
    };
  }

  /** 能力键 → {key, label}（一次批量查询；缺行用 key 兜底）。 */
  private async describeSkills(
    keys: readonly string[],
  ): Promise<A2aAgentSkillDto[]> {
    if (keys.length === 0) return [];
    const rows = await this.capabilities.find({
      where: { key: In([...keys]) },
      select: { key: true, label: true },
    });
    const labels = new Map(rows.map((row) => [row.key, row.label]));
    return keys.map((key) => ({ key, label: labels.get(key) ?? key }));
  }
}

/**
 * 岗位描述摘要：取 persona_prompt 的前若干字符并压掉换行。
 *
 * 为什么截断：卡片是「一眼看懂」，不是文档搬运；完整人格提示词属内部资产，
 * 也不该出现在对外的发现面上。
 */
export function summarizeDescription(raw: string | null): string | null {
  if (!raw) return null;
  const flat = raw.replace(/\s+/g, " ").trim();
  if (flat.length === 0) return null;
  return flat.length <= DESCRIPTION_MAX
    ? flat
    : flat.slice(0, DESCRIPTION_MAX) + "…";
}
