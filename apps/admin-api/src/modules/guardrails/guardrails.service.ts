import { Injectable, Logger, OnModuleInit, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import {
  Between,
  LessThanOrEqual,
  MoreThanOrEqual,
  Repository,
  type FindOptionsWhere,
} from "typeorm";

import {
  clampPage,
  clampPageSize,
} from "../../common/utils/pagination-bounds.util";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { AuditService } from "../audit/audit.service";
import {
  BUILTIN_PII_RULES,
  BUILTIN_SECRET_RULES,
  DEFAULT_REDACTION,
  EXCERPT_CONTEXT_AFTER,
  EXCERPT_CONTEXT_BEFORE,
  GUARDRAIL_ACTIONS,
  GUARDRAIL_DIRECTIONS,
  GUARDRAIL_EVALUATE_DIRECTIONS,
  GUARDRAIL_RULE_TYPES,
  MAX_EVALUATE_TEXT_LENGTH,
  MAX_EXCERPT_LENGTH,
  MAX_RULE_LABEL_LENGTH,
  MAX_RULE_PATTERN_LENGTH,
  MAX_RULE_REPLACEMENT_LENGTH,
  MAX_RULES_PER_POLICY,
  type GuardrailAction,
  type GuardrailDirection,
  type GuardrailEvaluateDirection,
  type GuardrailRule,
  type GuardrailRuleType,
  type GuardrailStructuredKind,
} from "./constants";
import { GuardrailPolicy } from "./entities/guardrail-policy.entity";
import { GuardrailHit } from "./entities/guardrail-hit.entity";
import { GuardrailsError } from "./guardrails.errors";
import { CreateGuardrailPolicyDto } from "./dto/create-guardrail-policy.dto";
import { UpdateGuardrailPolicyDto } from "./dto/update-guardrail-policy.dto";
import { ListGuardrailPoliciesQueryDto } from "./dto/list-guardrail-policies-query.dto";
import {
  EvaluateGuardrailDto,
  type GuardrailStructuredEvaluateResultDto,
} from "./dto/evaluate-guardrail.dto";
import { ListGuardrailHitsQueryDto } from "./dto/list-guardrail-hits-query.dto";
import type { GuardrailRuleDto } from "./dto/guardrail-rule.dto";
import {
  planStructuredRedaction,
  setBySegments,
} from "./structured-redaction.util";
import {
  GuardrailEvaluateResultDto,
  GuardrailHitListDto,
  GuardrailHitViewDto,
  GuardrailPolicyListDto,
  GuardrailPolicyViewDto,
  GuardrailRuleViewDto,
} from "./dto/guardrail-view.dto";

/** 单窗口正则扫描上限（20000 字符）与跨窗重叠宽度（512 字符），防止边界切片逃逸。 */
const EVALUATE_WINDOW_SIZE = MAX_EVALUATE_TEXT_LENGTH;
const EVALUATE_WINDOW_OVERLAP = 512;
const EVALUATE_WINDOW_STEP = EVALUATE_WINDOW_SIZE - EVALUATE_WINDOW_OVERLAP;
/** 文本评估硬上限（500000 字符）：超限按 fail-closed 拦截，绝不静默截断放行。 */
export const MAX_EVALUATE_HARD_CEILING = 500_000;
const SYSTEM_CEILING_POLICY_ID = "00000000-0000-0000-0000-000000000000";

/** 编译后的规则展开单元（keyword / regex / pii 子项 / secret 子项）。 */
interface ResolvedRuleUnit {
  pattern: string;
  flags: string;
  label: string;
  replacement: string;
}

interface MaskResult {
  matched: boolean;
  masked: string;
  firstMatchIndex: number;
  firstMatchLength: number;
}

interface ResolvedPolicyRule {
  units: ResolvedRuleUnit[];
}

interface ResolvedPolicy {
  policy: GuardrailPolicy;
  rules: ResolvedPolicyRule[];
}

/**
 * W7-3：内容安全护栏服务。
 *
 * 能力面：
 *  - 策略 CRUD（管理员；名称唯一；规则校验 / 正则编译检查；内置策略受保护）；
 *  - 评估引擎 `evaluateText(direction, text)`：按 priority DESC, createdAt ASC
 *    依次评估启用且方向匹配的策略，收集命中（excerpt 为脱敏后片段）；
 *    整体结论 block > redact > flag > allow；
 *  - 测试预览 `evaluate`：可选 `persist=true` 把命中写入 `guardrail_hits`；
 *  - 命中记录分页查询（管理员）。
 *
 * 安全口径：
 *  - 文本按 `MAX_EVALUATE_TEXT_LENGTH`（20000 字符）分窗 + 512 字符重叠扫描，
 *    消除 20KB 前缀绕过与静默截断；超过 `MAX_EVALUATE_HARD_CEILING`（500000 字符）
 *    按 fail-closed 直接拦截（`action: "block"`）；
 *  - 规则 pattern 上限 200 字符，regex 在创建 / 更新时编译校验；
 *  - excerpt 只保留脱敏后片段（≤500 字符），不落原文；
 *  - 正则执行基于 JS 引擎（无回溯超时），单窗长度上限控制最坏耗时。
 */
@Injectable()
export class GuardrailsService implements OnModuleInit {
  private readonly logger = new Logger(GuardrailsService.name);

  constructor(
    @InjectRepository(GuardrailPolicy)
    private readonly policies: Repository<GuardrailPolicy>,
    @InjectRepository(GuardrailHit)
    private readonly hits: Repository<GuardrailHit>,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /**
   * R46-W9-5：首次启动种子内置策略（幂等、fail-open）。
   *
   * 浏览器真机验收发现全新库 `guardrail_policies` 为 0 行 `builtin=true`，
   * 导致「内置策略」受保护语义在安装后不可见；这里用固定名称 + `builtin=true`
   * 幂等写入两条策略：密钥脱敏（redact）与 PII 脱敏（redact），均 allowed
   * 通过 ON CONFLICT DO NOTHING 保证多副本只插一次，已存在的同名行不覆盖管理员改动。
   */
  async onModuleInit(): Promise<void> {
    try {
      const builtinPolicies: Array<{
        name: string;
        description: string;
        action: GuardrailAction;
        priority: number;
        rules: GuardrailRule[];
      }> = [
        {
          name: "内置：密钥与凭据脱敏",
          description:
            "命中 sk-/acf_/Bearer/PEM 密钥样式串时整值脱敏，保护模型上下文与工具回灌。",
          action: "redact",
          priority: 100,
          rules: [{ type: "secret" }],
        },
        {
          name: "内置：个人敏感信息脱敏",
          description: "命中邮箱 / 手机号 / 身份证号 / 银行卡号时整值脱敏。",
          action: "redact",
          priority: 90,
          rules: [{ type: "pii" }],
        },
      ];
      for (const item of builtinPolicies) {
        await this.policies.manager.query(
          `INSERT INTO "guardrail_policies"
             ("id", "name", "description", "direction", "action", "enabled", "builtin", "rules", "priority", "createdByUserId", "createdAt", "updatedAt")
           VALUES (gen_random_uuid(), $1, $2, 'both', $3, true, true, $4::jsonb, $5, 'system', now(), now())
           ON CONFLICT ("name") DO NOTHING`,
          [
            item.name,
            item.description,
            item.action,
            JSON.stringify(item.rules),
            item.priority,
          ],
        );
      }
    } catch (err: unknown) {
      this.logger.warn(
        `guardrail builtin policy seed skipped (fail-open): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // ── 策略 CRUD ─────────────────────────────────────────────────────────

  /** 列出策略（priority DESC, createdAt ASC）；支持 enabled 过滤。 */
  async listPolicies(
    query: Partial<ListGuardrailPoliciesQueryDto> = {},
  ): Promise<GuardrailPolicyListDto> {
    const where: FindOptionsWhere<GuardrailPolicy> = {};
    if (query.enabled !== undefined) where.enabled = query.enabled;
    const rows = await this.policies.find({
      where,
      order: { priority: "DESC", createdAt: "ASC" },
    });
    const sorted = this.sortPolicies(rows);
    return {
      items: sorted.map((row) => this.toPolicyView(row)),
      total: sorted.length,
    };
  }

  /** 读取策略详情；不存在 404。 */
  async getPolicy(id: string): Promise<GuardrailPolicyViewDto> {
    return this.toPolicyView(await this.loadPolicy(id));
  }

  /** 新建策略（管理员）；名称唯一、规则校验、默认值补齐。 */
  async createPolicy(
    user: AuthUser,
    dto: CreateGuardrailPolicyDto,
  ): Promise<GuardrailPolicyViewDto> {
    const name = this.requireName(dto.name);
    const duplicate = await this.policies.findOne({ where: { name } });
    if (duplicate) {
      throw new GuardrailsError("GUARDRAIL_DUPLICATE_NAME", { name });
    }

    const direction = dto.direction ?? "both";
    this.assertDirection(direction);
    const action = dto.action ?? "block";
    this.assertAction(action);
    const priority = dto.priority ?? 0;
    this.assertPriority(priority);
    const rules = this.normalizeRules(dto.rules);

    const entity = this.policies.create({
      name,
      description: this.normalizeDescription(dto.description),
      direction,
      action,
      enabled: dto.enabled ?? true,
      builtin: false,
      rules,
      priority,
      createdByUserId: String(user.id),
    });

    const saved = await this.savePolicy(entity, name);
    await this.writeAudit(user, "guardrail_policy.create", saved.id, {
      name: saved.name,
      direction: saved.direction,
      action: saved.action,
      enabled: saved.enabled,
      priority: saved.priority,
    });
    return this.toPolicyView(saved);
  }

  /**
   * 更新策略（管理员）。
   *
   * 内置策略只允许改 enabled / priority；携带其余字段一律 409
   * GUARDRAIL_INVALID_STATE。非内置策略按字段缺省保留旧值，规则重新校验。
   */
  async updatePolicy(
    user: AuthUser,
    id: string,
    dto: UpdateGuardrailPolicyDto,
  ): Promise<GuardrailPolicyViewDto> {
    const policy = await this.loadPolicy(id);

    if (policy.builtin) {
      if (
        dto.name !== undefined ||
        dto.description !== undefined ||
        dto.direction !== undefined ||
        dto.action !== undefined ||
        dto.rules !== undefined
      ) {
        throw new GuardrailsError("GUARDRAIL_INVALID_STATE", {
          reason: "内置策略仅允许修改启用状态与优先级",
        });
      }
      if (dto.enabled !== undefined) policy.enabled = dto.enabled;
      if (dto.priority !== undefined) {
        this.assertPriority(dto.priority);
        policy.priority = dto.priority;
      }
    } else {
      if (dto.name !== undefined) {
        const name = this.requireName(dto.name);
        if (name !== policy.name) {
          const duplicate = await this.policies.findOne({ where: { name } });
          if (duplicate && duplicate.id !== policy.id) {
            throw new GuardrailsError("GUARDRAIL_DUPLICATE_NAME", { name });
          }
          policy.name = name;
        }
      }
      if (dto.description !== undefined) {
        policy.description = this.normalizeDescription(dto.description);
      }
      if (dto.direction !== undefined) {
        this.assertDirection(dto.direction);
        policy.direction = dto.direction;
      }
      if (dto.action !== undefined) {
        this.assertAction(dto.action);
        policy.action = dto.action;
      }
      if (dto.enabled !== undefined) policy.enabled = dto.enabled;
      if (dto.priority !== undefined) {
        this.assertPriority(dto.priority);
        policy.priority = dto.priority;
      }
      if (dto.rules !== undefined) {
        policy.rules = this.normalizeRules(dto.rules);
      }
    }

    const saved = await this.savePolicy(policy, policy.name);
    await this.writeAudit(user, "guardrail_policy.update", saved.id, {
      name: saved.name,
      direction: saved.direction,
      action: saved.action,
      enabled: saved.enabled,
      priority: saved.priority,
      builtin: saved.builtin,
    });
    return this.toPolicyView(saved);
  }

  /** 删除策略（管理员）；内置策略 409。 */
  async deletePolicy(user: AuthUser, id: string): Promise<void> {
    const policy = await this.loadPolicy(id);
    if (policy.builtin) {
      throw new GuardrailsError("GUARDRAIL_INVALID_STATE", {
        reason: "内置策略不可删除",
      });
    }
    await this.policies.delete({ id: policy.id });
    await this.writeAudit(user, "guardrail_policy.delete", policy.id, {
      name: policy.name,
      direction: policy.direction,
      action: policy.action,
    });
  }

  // ── 评估 ──────────────────────────────────────────────────────────────

  /**
   * 测试预览评估：调用 `evaluateText`，`persist=true` 时把命中写入
   * `guardrail_hits`（userId=当前用户，source='evaluate'）。不写审计，避免刷屏。
   */
  async evaluate(
    user: AuthUser,
    dto: EvaluateGuardrailDto,
  ): Promise<GuardrailEvaluateResultDto> {
    const result = await this.evaluateText(dto.direction, dto.text);
    if (dto.persist === true && result.hits.length > 0) {
      const createdAt = new Date();
      const entities = result.hits.map((hit) =>
        this.hits.create({
          policyId:
            hit.policyId === SYSTEM_CEILING_POLICY_ID ? null : hit.policyId,
          policyName: hit.policyName,
          direction: dto.direction,
          action: hit.action,
          ruleLabel: hit.ruleLabel,
          excerpt: hit.excerpt,
          userId: String(user.id),
          source: "evaluate",
          createdAt,
        }),
      );
      await this.hits.save(entities);
    }
    return result;
  }

  /**
   * 评估文本（不落库，供后续 agent runtime 接入）。
   *
   * 评估顺序：enabled=true 且 `policy.direction === 'both' || === direction`
   * 的策略按 priority DESC, createdAt ASC 依次评估；redact 策略的规则按数组
   * 顺序对当前文本逐条替换，后续策略基于替换后的文本继续评估。
   *
   * 命中收集：每条规则展开后的每个匹配单元在首次命中时收集一条 hit；excerpt
   * 取该匹配上下文并用全部命中规则二次脱敏（避免上下文中的其他敏感串泄漏），
   * 截断到 500 字符。
   *
   * 整体结论：任一 block 命中 → block（blocked=true，output=原文）；否则有
   * redact → redact（output=逐策略脱敏后的文本）；否则有 flag → flag（output=
   * 原文）；否则 allow（output=原文）。
   */
  async evaluateText(
    direction: GuardrailEvaluateDirection,
    rawText: string,
  ): Promise<GuardrailEvaluateResultDto> {
    this.assertEvaluateDirection(direction);
    const original = typeof rawText === "string" ? rawText : "";
    if (original.length > MAX_EVALUATE_HARD_CEILING) {
      return this.buildCeilingBlockedResult(original);
    }
    const text = original;

    const enabled = await this.loadEnabledPolicies();
    const matching = enabled.filter(
      (policy) => policy.direction === "both" || policy.direction === direction,
    );
    const resolved: ResolvedPolicy[] = matching.map((policy) => ({
      policy,
      rules: (policy.rules ?? []).map((rule) => ({
        units: this.resolveRuleUnits(rule),
      })),
    }));
    const allUnits = resolved.flatMap((entry) =>
      entry.rules.flatMap((rule) => rule.units),
    );
    // 用于 excerpt 的全量脱敏底本：保持长度不变（匹配片段替换为等长 *），
    // 这样按原文下标切片时不会截断到未脱敏的敏感串（如 PEM 头 / 长密钥）。
    const safeFull = allUnits.reduce(
      (acc, unit) => this.maskLengthPreserving(acc, unit),
      text,
    );

    let working = text;
    const hits: GuardrailEvaluateResultDto["hits"] = [];
    let hasBlock = false;
    let hasRedact = false;
    let hasFlag = false;

    for (const entry of resolved) {
      const { policy } = entry;
      let policyHit = false;

      for (const rule of entry.rules) {
        for (const unit of rule.units) {
          // 命中判定始终基于原文：block / flag 不因高优先级 redact 先替换而漏判。
          const result = this.maskText(text, unit);
          if (!result.matched) continue;
          policyHit = true;
          hits.push({
            policyId: policy.id,
            policyName: policy.name,
            action: policy.action,
            ruleLabel: unit.label,
            excerpt: this.buildExcerpt(
              safeFull,
              result.firstMatchIndex,
              result.firstMatchLength,
              unit.replacement,
            ),
          });
          if (policy.action === "redact") {
            const redacted = this.maskText(working, unit);
            if (redacted.matched) {
              working = redacted.masked;
              if (working.length > MAX_EVALUATE_HARD_CEILING) {
                return this.buildCeilingBlockedResult(original);
              }
            }
          }
        }
      }

      if (!policyHit) continue;
      if (policy.action === "block") hasBlock = true;
      else if (policy.action === "redact") hasRedact = true;
      else hasFlag = true;
    }

    const action: GuardrailEvaluateResultDto["action"] = hasBlock
      ? "block"
      : hasRedact
        ? "redact"
        : hasFlag
          ? "flag"
          : "allow";
    const blocked = action === "block";
    const output = !blocked && action === "redact" ? working : text;
    return { action, blocked, output, hits };
  }

  private buildCeilingBlockedResult(
    original: string,
  ): GuardrailEvaluateResultDto {
    const excerpt =
      `Text length (${original.length}) exceeds maximum evaluable ceiling ` +
      `(${MAX_EVALUATE_HARD_CEILING}); blocked fail-closed.`;
    return {
      action: "block",
      blocked: true,
      output: original,
      hits: [
        {
          policyId: SYSTEM_CEILING_POLICY_ID,
          policyName: "system:max-evaluate-length",
          action: "block",
          ruleLabel: "guardrail:text_too_large",
          excerpt: excerpt.slice(0, MAX_EXCERPT_LENGTH),
        },
      ],
    };
  }

  /**
   * W9-2：结构化容器 fail-closed 脱敏评估（服务层入口，不落库、不写审计）。
   *
   * 口径：
   *  - 敏感键名（apiKey / authorization / cookie / token / password / secret /
   *    privateKey / credential 等，大小写与分隔符归一）的值一律全量替换为
   *    `[REDACTED]`，不依赖值形态正则是否命中；嵌套对象/数组中的敏感键同此规则；
   *  - DSN 容器的 userinfo 密码段替换为 `[REDACTED]`，保留 scheme / user / host /
   *    port / db；敏感 query 参数同样脱敏；
   *  - 非敏感键的值（含 DSN 脱敏后的串）交给既有 `evaluateText` 判定；
   *    redact 结论把脱敏后的文本回写，block 结论把整体 `blocked` 置 true；
   *  - 敏感键原始值只用于策略 block 判定，绝不进入 `redacted`、`hits` 或日志；
   *  - 深度 / 键数 / 字节数超限时以 `[TRUNCATED]` 标记截断而非抛穿；
   *  - 无策略时敏感键与 DSN 密码段仍脱敏，`action='allow'` 且 `blocked=false`。
   */
  async evaluateStructured(
    kind: GuardrailStructuredKind,
    record: Record<string, unknown>,
    direction: GuardrailEvaluateDirection = "output",
  ): Promise<GuardrailStructuredEvaluateResultDto> {
    this.assertEvaluateDirection(direction);
    const plan = planStructuredRedaction(kind, record);
    const hits: GuardrailEvaluateResultDto["hits"] = [];
    let hasBlock = false;
    let hasRedact = false;
    let hasFlag = false;

    for (const leaf of plan.leaves) {
      const evaluated = await this.evaluateText(direction, leaf.text);
      for (const hit of evaluated.hits) {
        // 敏感键原文即使命中 block/redact，也不把 excerpt 暴露给调用方；
        // hits 仅记录策略标签与动作，供排障与审计计数。
        hits.push(
          leaf.sensitive ? { ...hit, excerpt: DEFAULT_REDACTION } : hit,
        );
      }
      if (evaluated.blocked) {
        hasBlock = true;
      } else if (evaluated.action === "redact") {
        hasRedact = true;
        if (!leaf.sensitive) {
          setBySegments(plan.redacted, leaf.segments, evaluated.output);
        }
      } else if (evaluated.action === "flag") {
        hasFlag = true;
      }
    }

    const action: GuardrailEvaluateResultDto["action"] = hasBlock
      ? "block"
      : hasRedact
        ? "redact"
        : hasFlag
          ? "flag"
          : "allow";
    return {
      action,
      blocked: hasBlock,
      redacted: plan.redacted,
      hits,
      redactedKeys: plan.redactedKeys,
    };
  }

  // ── 命中记录 ──────────────────────────────────────────────────────────

  /** 分页查询命中记录（管理员）；支持 policyId / direction / action / from / to。 */
  async listHits(
    query: Partial<ListGuardrailHitsQueryDto>,
  ): Promise<GuardrailHitListDto> {
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);

    const where: FindOptionsWhere<GuardrailHit> = {};
    if (query.policyId) where.policyId = query.policyId;
    if (query.direction) where.direction = query.direction;
    if (query.action) where.action = query.action;
    const range = this.createdAtRange(query.from, query.to);
    if (range) where.createdAt = range;

    const [rows, total] = await this.hits.findAndCount({
      where,
      order: { createdAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });

    return {
      items: rows.map((row) => this.toHitView(row)),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
    };
  }

  // ── 内部：加载与校验 ──────────────────────────────────────────────────

  private async loadPolicy(id: string): Promise<GuardrailPolicy> {
    const policy = await this.policies.findOne({ where: { id } });
    if (!policy) {
      throw new GuardrailsError("GUARDRAIL_NOT_FOUND");
    }
    return policy;
  }

  private async loadEnabledPolicies(): Promise<GuardrailPolicy[]> {
    const rows = await this.policies.find({
      where: { enabled: true },
      order: { priority: "DESC", createdAt: "ASC" },
    });
    return this.sortPolicies(rows);
  }

  private sortPolicies(rows: GuardrailPolicy[]): GuardrailPolicy[] {
    return [...rows].sort((a, b) => {
      if (b.priority !== a.priority) return b.priority - a.priority;
      const at = a.createdAt ? new Date(a.createdAt).getTime() : 0;
      const bt = b.createdAt ? new Date(b.createdAt).getTime() : 0;
      return at - bt;
    });
  }

  private async savePolicy(
    entity: GuardrailPolicy,
    name: string,
  ): Promise<GuardrailPolicy> {
    try {
      return await this.policies.save(entity);
    } catch (err: unknown) {
      if (this.isUniqueViolation(err)) {
        throw new GuardrailsError("GUARDRAIL_DUPLICATE_NAME", { name });
      }
      throw err;
    }
  }

  private isUniqueViolation(err: unknown): boolean {
    if (!err || typeof err !== "object") return false;
    const candidate = err as {
      code?: unknown;
      driverError?: { code?: unknown };
    };
    return (
      candidate.code === "23505" || candidate.driverError?.code === "23505"
    );
  }

  private requireName(raw: string): string {
    const name = (raw ?? "").trim();
    if (!name) {
      throw new GuardrailsError("GUARDRAIL_INVALID_RULE", {
        reason: "策略名称不能为空",
      });
    }
    if (name.length > 120) {
      throw new GuardrailsError("GUARDRAIL_INVALID_RULE", {
        reason: "策略名称超过 120 字符",
      });
    }
    return name;
  }

  private normalizeDescription(raw: string | null | undefined): string | null {
    if (raw === null || raw === undefined) return null;
    const text = raw.trim();
    return text ? text : null;
  }

  private assertDirection(direction: GuardrailDirection): void {
    if (!GUARDRAIL_DIRECTIONS.includes(direction)) {
      throw new GuardrailsError("GUARDRAIL_INVALID_RULE", {
        reason: "策略方向不合法",
      });
    }
  }

  private assertAction(action: GuardrailAction): void {
    if (!GUARDRAIL_ACTIONS.includes(action)) {
      throw new GuardrailsError("GUARDRAIL_INVALID_RULE", {
        reason: "策略动作不合法",
      });
    }
  }

  private assertPriority(priority: number): void {
    if (!Number.isInteger(priority)) {
      throw new GuardrailsError("GUARDRAIL_INVALID_RULE", {
        reason: "优先级必须为整数",
      });
    }
  }

  private assertEvaluateDirection(direction: GuardrailEvaluateDirection): void {
    if (!GUARDRAIL_EVALUATE_DIRECTIONS.includes(direction)) {
      throw new GuardrailsError("GUARDRAIL_INVALID_RULE", {
        reason: "评估方向不合法",
      });
    }
  }

  // ── 内部：规则归一化与展开 ────────────────────────────────────────────

  private normalizeRules(raw: GuardrailRuleDto[]): GuardrailRule[] {
    if (!Array.isArray(raw) || raw.length === 0) {
      throw new GuardrailsError("GUARDRAIL_INVALID_RULE", {
        reason: "规则列表不能为空",
      });
    }
    if (raw.length > MAX_RULES_PER_POLICY) {
      throw new GuardrailsError("GUARDRAIL_INVALID_RULE", {
        reason: `规则数量不能超过 ${MAX_RULES_PER_POLICY} 条`,
      });
    }
    return raw.map((rule, index) => this.normalizeRule(rule, index));
  }

  private normalizeRule(raw: GuardrailRuleDto, index: number): GuardrailRule {
    const ordinal = index + 1;
    if (!raw || typeof raw !== "object") {
      throw new GuardrailsError("GUARDRAIL_INVALID_RULE", {
        reason: `第 ${ordinal} 条规则格式不合法`,
      });
    }
    const type = raw.type as GuardrailRuleType;
    if (!GUARDRAIL_RULE_TYPES.includes(type)) {
      throw new GuardrailsError("GUARDRAIL_INVALID_RULE", {
        reason: `第 ${ordinal} 条规则类型不支持`,
      });
    }

    if (
      raw.label !== undefined &&
      raw.label !== null &&
      typeof raw.label !== "string"
    ) {
      throw new GuardrailsError("GUARDRAIL_INVALID_RULE", {
        reason: `第 ${ordinal} 条规则 label 不合法`,
      });
    }
    const label = typeof raw.label === "string" ? raw.label.trim() : "";
    if (label.length > MAX_RULE_LABEL_LENGTH) {
      throw new GuardrailsError("GUARDRAIL_INVALID_RULE", {
        reason: `第 ${ordinal} 条规则 label 超过 ${MAX_RULE_LABEL_LENGTH} 字符`,
      });
    }

    if (
      raw.caseSensitive !== undefined &&
      raw.caseSensitive !== null &&
      typeof raw.caseSensitive !== "boolean"
    ) {
      throw new GuardrailsError("GUARDRAIL_INVALID_RULE", {
        reason: `第 ${ordinal} 条规则 caseSensitive 不合法`,
      });
    }
    const caseSensitive = raw.caseSensitive === true;

    let replacement: string | undefined;
    if (raw.replacement !== undefined && raw.replacement !== null) {
      if (typeof raw.replacement !== "string") {
        throw new GuardrailsError("GUARDRAIL_INVALID_RULE", {
          reason: `第 ${ordinal} 条规则 replacement 不合法`,
        });
      }
      if (raw.replacement.length > MAX_RULE_REPLACEMENT_LENGTH) {
        throw new GuardrailsError("GUARDRAIL_INVALID_RULE", {
          reason: `第 ${ordinal} 条规则 replacement 超过 ${MAX_RULE_REPLACEMENT_LENGTH} 字符`,
        });
      }
      replacement = raw.replacement;
    }

    if (
      raw.pattern !== undefined &&
      raw.pattern !== null &&
      typeof raw.pattern !== "string"
    ) {
      throw new GuardrailsError("GUARDRAIL_INVALID_RULE", {
        reason: `第 ${ordinal} 条规则 pattern 不合法`,
      });
    }
    const pattern = typeof raw.pattern === "string" ? raw.pattern : "";
    if (pattern.length > MAX_RULE_PATTERN_LENGTH) {
      throw new GuardrailsError("GUARDRAIL_INVALID_RULE", {
        reason: `第 ${ordinal} 条规则 pattern 超过 ${MAX_RULE_PATTERN_LENGTH} 字符`,
      });
    }

    if (type === "keyword" || type === "regex") {
      if (!pattern.trim()) {
        throw new GuardrailsError("GUARDRAIL_INVALID_RULE", {
          reason: `第 ${ordinal} 条规则缺少 pattern`,
        });
      }
      if (type === "regex") {
        try {
          new RegExp(pattern, this.regexFlags(caseSensitive));
        } catch {
          throw new GuardrailsError("GUARDRAIL_INVALID_PATTERN", {
            index: ordinal,
          });
        }
      }
      const normalized: GuardrailRule = { type, pattern, caseSensitive };
      if (replacement !== undefined) normalized.replacement = replacement;
      if (label) normalized.label = label;
      return normalized;
    }

    const normalized: GuardrailRule = { type, caseSensitive };
    if (replacement !== undefined) normalized.replacement = replacement;
    if (label) normalized.label = label;
    return normalized;
  }

  private regexFlags(caseSensitive: boolean): string {
    return caseSensitive ? "g" : "gi";
  }

  private resolveRuleUnits(rule: GuardrailRule): ResolvedRuleUnit[] {
    const replacement =
      rule.replacement !== undefined ? rule.replacement : DEFAULT_REDACTION;
    const flags = this.regexFlags(rule.caseSensitive === true);

    if (rule.type === "keyword") {
      return [
        {
          pattern: this.escapeRegExp(rule.pattern ?? ""),
          flags,
          label: this.ruleLabel(rule.label, "keyword"),
          replacement,
        },
      ];
    }
    if (rule.type === "regex") {
      return [
        {
          pattern: rule.pattern ?? "",
          flags,
          label: this.ruleLabel(rule.label, "regex"),
          replacement,
        },
      ];
    }

    const builtins =
      rule.type === "pii" ? BUILTIN_PII_RULES : BUILTIN_SECRET_RULES;
    return builtins.map((unit) => ({
      pattern: unit.pattern,
      flags,
      label: this.combineLabel(rule.label, unit.label),
      replacement,
    }));
  }

  private ruleLabel(label: string | undefined, fallback: string): string {
    const value = (label ?? "").trim() || fallback;
    return value.slice(0, MAX_RULE_LABEL_LENGTH);
  }

  private combineLabel(label: string | undefined, unitLabel: string): string {
    const base = (label ?? "").trim();
    const combined = base ? base + " · " + unitLabel : unitLabel;
    return combined.slice(0, MAX_RULE_LABEL_LENGTH);
  }

  private escapeRegExp(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  // ── 内部：匹配与脱敏 ──────────────────────────────────────────────────

  /**
   * 按有界重叠窗口（每窗 20000 字符、重叠 512 字符）扫描全文本，返回按原文偏移
   * 排序并合并重叠区间后的全局命中列表；严格相邻而不重叠的命中保持各自独立。
   */
  private findUnitMatches(
    text: string,
    unit: ResolvedRuleUnit,
  ): Array<{ start: number; end: number }> {
    const spans: Array<{ start: number; end: number }> = [];
    const scanSlice = (slice: string, offset: number): void => {
      const regex = new RegExp(unit.pattern, unit.flags);
      let match: RegExpExecArray | null;
      while ((match = regex.exec(slice)) !== null) {
        const full = match[0];
        if (full.length === 0) {
          regex.lastIndex = match.index + 1;
          continue;
        }
        spans.push({
          start: offset + match.index,
          end: offset + match.index + full.length,
        });
      }
    };

    if (text.length <= EVALUATE_WINDOW_SIZE) {
      scanSlice(text, 0);
      return spans;
    }

    let windowStart = 0;
    while (windowStart < text.length) {
      const windowEnd = Math.min(
        text.length,
        windowStart + EVALUATE_WINDOW_SIZE,
      );
      scanSlice(text.slice(windowStart, windowEnd), windowStart);
      if (windowEnd >= text.length) break;
      windowStart += EVALUATE_WINDOW_STEP;
    }

    if (spans.length <= 1) return spans;

    spans.sort((a, b) => a.start - b.start || b.end - a.end);
    const merged: Array<{ start: number; end: number }> = [spans[0]];
    for (let i = 1; i < spans.length; i += 1) {
      const prev = merged[merged.length - 1];
      const next = spans[i];
      if (next.start < prev.end) {
        if (next.end > prev.end) {
          prev.end = next.end;
        }
      } else {
        merged.push({ start: next.start, end: next.end });
      }
    }
    return merged;
  }

  /**
   * 用单个规则单元扫描文本：收集全部匹配并替换为 replacement（支持超 20KB 文本的有界重叠分窗拼接）。
   * 返回 masked（全部命中替换后的文本）与首个匹配在原文中的下标 / 长度。
   * 零长度匹配会被跳过，避免 exec 死循环。
   */
  private maskText(text: string, unit: ResolvedRuleUnit): MaskResult {
    const spans = this.findUnitMatches(text, unit);
    if (spans.length === 0) {
      return {
        matched: false,
        masked: text,
        firstMatchIndex: -1,
        firstMatchLength: 0,
      };
    }

    const parts: string[] = [];
    let last = 0;
    for (const span of spans) {
      parts.push(text.slice(last, span.start));
      parts.push(unit.replacement);
      last = span.end;
    }
    parts.push(text.slice(last));
    return {
      matched: true,
      masked: parts.join(""),
      firstMatchIndex: spans[0].start,
      firstMatchLength: spans[0].end - spans[0].start,
    };
  }

  /**
   * 等长脱敏：把全部匹配片段替换为等长 `*`（保留换行），文本长度不变，
   * 供 excerpt 按原文下标安全切片。
   */
  private maskLengthPreserving(text: string, unit: ResolvedRuleUnit): string {
    const spans = this.findUnitMatches(text, unit);
    if (spans.length === 0) return text;

    const parts: string[] = [];
    let last = 0;
    for (const span of spans) {
      parts.push(text.slice(last, span.start));
      parts.push(text.slice(span.start, span.end).replace(/[^\n\r]/g, "*"));
      last = span.end;
    }
    parts.push(text.slice(last));
    return parts.join("");
  }

  /**
   * 从全量脱敏底本截取命中上下文：底本长度与原文一致，按首个匹配下标取
   * 前后余量后，把该匹配区间替换为规则 replacement（如 [REDACTED]）；最终
   * 截断到 500 字符。上下文中的其他敏感片段已由底本替换为 *，不会泄漏。
   */
  private buildExcerpt(
    safeFull: string,
    matchIndex: number,
    matchLength: number,
    replacement: string,
  ): string {
    const from = Math.max(0, matchIndex - EXCERPT_CONTEXT_BEFORE);
    const to = Math.min(
      safeFull.length,
      matchIndex + matchLength + EXCERPT_CONTEXT_AFTER,
    );
    let excerpt = safeFull.slice(from, to);
    const relStart = matchIndex - from;
    const relEnd = relStart + matchLength;
    excerpt = excerpt.slice(0, relStart) + replacement + excerpt.slice(relEnd);
    if (from > 0) excerpt = "…" + excerpt;
    if (to < safeFull.length) excerpt = excerpt + "…";
    if (excerpt.length > MAX_EXCERPT_LENGTH) {
      excerpt = excerpt.slice(0, MAX_EXCERPT_LENGTH);
    }
    return excerpt;
  }

  // ── 内部：查询与视图 ──────────────────────────────────────────────────

  private createdAtRange(from?: string, to?: string) {
    const fromDate = from ? new Date(from) : null;
    const toDate = to ? new Date(to) : null;
    if (fromDate && toDate) return Between(fromDate, toDate);
    if (fromDate) return MoreThanOrEqual(fromDate);
    if (toDate) return LessThanOrEqual(toDate);
    return null;
  }

  private async writeAudit(
    user: AuthUser,
    action: string,
    resourceId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action,
        resource: "guardrail_policy",
        resourceId,
        userId: user.id,
        username: user.username,
        detail,
      });
    } catch (err: unknown) {
      this.logger.warn(
        "audit " + action + " failed (fail-open): " + String(err),
      );
    }
  }

  private toRuleView(rule: GuardrailRule): GuardrailRuleViewDto {
    const view: GuardrailRuleViewDto = { type: rule.type };
    if (rule.pattern !== undefined) view.pattern = rule.pattern;
    if (rule.replacement !== undefined) view.replacement = rule.replacement;
    if (rule.label !== undefined) view.label = rule.label;
    view.caseSensitive = rule.caseSensitive === true;
    return view;
  }

  private toPolicyView(row: GuardrailPolicy): GuardrailPolicyViewDto {
    return {
      id: row.id,
      name: row.name,
      description: row.description ?? null,
      direction: row.direction,
      action: row.action,
      enabled: row.enabled,
      builtin: row.builtin,
      rules: (row.rules ?? []).map((rule) => this.toRuleView(rule)),
      priority: row.priority,
      createdByUserId: row.createdByUserId,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private toHitView(row: GuardrailHit): GuardrailHitViewDto {
    return {
      id: row.id,
      policyId: row.policyId ?? null,
      policyName: row.policyName,
      direction: row.direction,
      action: row.action,
      ruleLabel: row.ruleLabel,
      excerpt: row.excerpt,
      userId: row.userId ?? null,
      source: row.source,
      createdAt: row.createdAt,
    };
  }
}
