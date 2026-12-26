import { randomUUID } from "node:crypto";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository } from "typeorm";

import { AppError } from "../../common/errors/app-error";
import type { AuthUser } from "../../common/interfaces/auth-user.interface";
import { sanitizeSecrets } from "../../common/utils/sanitize-secrets.util";
import { AgentSession } from "../agent/entities/agent-session.entity";
import { AgentStep } from "../agent/entities/agent-step.entity";
import {
  AgentToolCall,
  type AgentToolCallStatus,
} from "../agent/entities/agent-tool-call.entity";
import { assertAgentSessionAccess } from "../agent/runtime/agent-session-ownership";
import { AuditService } from "../audit/audit.service";
import { UserRole } from "../users/entities/user.entity";
import { AgentEvalsError } from "./agent-evals.errors";
import type {
  EvalHarvestPolarity,
  HarvestFromSessionResultDto,
} from "./dto/eval-taxonomy-harvester.dto";
import type { EvalCaseViewDto } from "./dto/eval-view.dto";
import { EvalCase } from "./entities/eval-case.entity";
import { EvalDataset } from "./entities/eval-dataset.entity";

const MAX_INPUT_CHARS = 16000;
const MAX_EXPECTED_OUTPUT_CHARS = 16000;
const MAX_RUBRIC_CHARS = 18000;
const MAX_ANTI_PATTERN_EXCERPT_CHARS = 4000;
const MAX_TOOL_MILESTONES = 50;
const MAX_TAGS = 20;
const MAX_TAG_LENGTH = 48;

const FAILED_TOOL_STATUSES: ReadonlySet<AgentToolCallStatus> = new Set([
  "error",
  "timeout",
  "denied",
  "circuit_open",
]);

/** PII 脱敏正则：在全仓唯一 `sanitizeSecrets` 之后补充常见个人隐私字段打码。 */
const EMAIL_PII_RE =
  /\b(?!git@)[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/gi;
const CN_MOBILE_PII_RE = /(?<!\d)(?:\+?86[- ]?)?1[3-9]\d{9}(?!\d)/g;
const CN_ID_CARD_PII_RE =
  /(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/g;

const CONTEXT_PROMPT_KEYS = [
  "prompt",
  "goal",
  "question",
  "task",
  "instruction",
  "message",
] as const;

export interface HarvestFromSessionOptions {
  polarity?: EvalHarvestPolarity;
  tags?: string[];
  rubric?: string | null;
  weight?: number;
  orderIndex?: number;
  dryRun?: boolean;
}

export interface ScrubbedTextResult {
  text: string;
  redacted: boolean;
}

/**
 * 统一脱敏入口：先走全仓 `sanitizeSecrets` 清除密钥/凭据/高熵 token，再脱敏
 * 邮箱 / 手机号 / 身份证号等 PII，最后截断（严守「先打码、后截断」不变量）。
 */
export function scrubEvalText(
  raw: string,
  maxLength?: number,
): ScrubbedTextResult {
  if (!raw) return { text: "", redacted: false };
  const withoutSecrets = sanitizeSecrets(raw);
  const withoutPii = withoutSecrets
    .replace(EMAIL_PII_RE, "[REDACTED_EMAIL]")
    .replace(CN_MOBILE_PII_RE, "[REDACTED_PHONE]")
    .replace(CN_ID_CARD_PII_RE, "[REDACTED_ID]");
  const redacted = withoutPii !== raw;
  const trimmed = withoutPii.trim();
  const text =
    maxLength != null && trimmed.length > maxLength
      ? trimmed.slice(0, maxLength)
      : trimmed;
  return { text, redacted };
}

/**
 * 脱敏生产会话 → 回归评测用例收获服务。
 *
 * 将真实排障/执行会话提炼为可复跑的 `EvalCase`：
 *  1. 校验目标评测集存在且调用者具备写权限（创建者或 ADMIN，不可见 404，越权 403）；
 *  2. 校验源会话存在且调用者具备读权限（`assertAgentSessionAccess(..., { mode: "read" })`，
 *     覆盖原发起人 / 交接接收人 / ADMIN；无权与不存在同形 404）；
 *  3. 提取用户开场提示词、助手最终输出与成功工具调用里程碑（`expectedTools`）；
 *  4. 对全部提取文本与标签执行密钥 + PII 脱敏；
 *  5. 支持 `positive` / `negative_anti_pattern` 极性、自定义 rubric、tags 与 `dryRun` 预览；
 *  6. 零迁移落库：将来源、极性、标签与 `expected_tools` 编码为结构化 rubric 元数据尾注，
 *     随运行快照透传至后续失败根因 Pareto 分析。
 */
@Injectable()
export class SessionEvalHarvesterService {
  private readonly logger = new Logger(SessionEvalHarvesterService.name);

  constructor(
    @InjectRepository(EvalDataset)
    private readonly datasets: Repository<EvalDataset>,
    @InjectRepository(EvalCase)
    private readonly cases: Repository<EvalCase>,
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  async harvestFromSession(
    datasetId: string,
    sessionId: string,
    options: HarvestFromSessionOptions = {},
    actor: AuthUser,
  ): Promise<HarvestFromSessionResultDto> {
    // 1. 校验目标评测集可见性与管理权
    const dataset = await this.loadManageableDataset(actor, datasetId);

    // 2. 校验源会话存在性与调用者读权限（owner / read-assignee / ADMIN）
    const sessionRepo = this.dataSource.getRepository(AgentSession);
    const session = await sessionRepo.findOne({ where: { id: sessionId } });
    if (!session) {
      throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId });
    }
    assertAgentSessionAccess(actor, session, { mode: "read" });

    // 3. 拉取步骤与工具调用台账
    const stepRepo = this.dataSource.getRepository(AgentStep);
    const toolRepo = this.dataSource.getRepository(AgentToolCall);
    const [steps, toolCalls] = await Promise.all([
      stepRepo.find({
        where: { sessionId: session.id },
        order: { seq: "ASC" },
      }),
      toolRepo.find({
        where: { sessionId: session.id },
        order: { createdAt: "ASC", id: "ASC" },
      }),
    ]);

    const rawPrompt = this.extractOpeningPrompt(session, steps);
    if (!rawPrompt) {
      throw new AppError("INVALID_VALUE_FORMAT");
    }
    const rawAssistantOutput = this.extractFinalAssistantOutput(session, steps);
    const { expectedTools, failedTools } =
      this.extractToolMilestones(toolCalls);

    // 4. 全量密钥 + PII 脱敏（先打码、后截断）
    let redactionsApplied = false;
    const scrubbedPrompt = scrubEvalText(rawPrompt, MAX_INPUT_CHARS);
    redactionsApplied = redactionsApplied || scrubbedPrompt.redacted;
    if (!scrubbedPrompt.text) {
      throw new AppError("INVALID_VALUE_FORMAT");
    }

    const scrubbedOutput = rawAssistantOutput
      ? scrubEvalText(rawAssistantOutput, MAX_EXPECTED_OUTPUT_CHARS)
      : { text: "", redacted: false };
    redactionsApplied = redactionsApplied || scrubbedOutput.redacted;

    const scrubbedError = session.errorMessage
      ? scrubEvalText(session.errorMessage, MAX_ANTI_PATTERN_EXCERPT_CHARS)
      : { text: "", redacted: false };
    redactionsApplied = redactionsApplied || scrubbedError.redacted;

    const { tags, redacted: tagsRedacted } = this.normalizeTags(options.tags);
    redactionsApplied = redactionsApplied || tagsRedacted;

    const customRubric = options.rubric
      ? scrubEvalText(options.rubric, MAX_RUBRIC_CHARS - 512)
      : { text: "", redacted: false };
    redactionsApplied = redactionsApplied || customRubric.redacted;

    // 5. 按极性构造 EvalCase 字段（零迁移：结构化元信息写入 rubric 尾注）
    const polarity: EvalHarvestPolarity = options.polarity ?? "positive";
    const expectedOutput = this.buildExpectedOutput(
      polarity,
      scrubbedOutput.text || null,
      scrubbedError.text || null,
    );
    const rubric = this.buildRubric({
      sessionId: session.id,
      sessionKind: session.kind,
      polarity,
      tags,
      expectedTools,
      failedTools,
      customRubric: customRubric.text || null,
    });

    const weight = this.normalizeWeight(options.weight);
    const orderIndex = await this.resolveOrderIndex(
      dataset.id,
      options.orderIndex,
    );
    const dryRun = options.dryRun === true;

    const preview = {
      input: scrubbedPrompt.text,
      expectedOutput,
      rubric,
      weight,
      orderIndex,
    };

    if (dryRun) {
      return {
        dryRun: true,
        datasetId: dataset.id,
        sessionId: session.id,
        polarity,
        tags,
        expectedTools,
        failedTools,
        redactionsApplied,
        preview,
        createdCase: null,
      };
    }

    // 6. 落库 EvalCase + 写元数据审计（审计绝不记录原始 prompt / output 文本）
    const now = new Date();
    const row = this.cases.create({
      id: randomUUID(),
      datasetId: dataset.id,
      input: preview.input,
      expectedOutput: preview.expectedOutput,
      rubric: preview.rubric,
      weight: preview.weight,
      orderIndex: preview.orderIndex,
      createdAt: now,
      updatedAt: now,
    });
    await this.cases.insert(row);
    const saved = (await this.cases.findOne({ where: { id: row.id } })) ?? row;

    await this.writeAudit(
      actor,
      "agent_eval.case_harvest_from_session",
      saved.id,
      {
        datasetId: dataset.id,
        sessionId: session.id,
        polarity,
        tags,
        expectedToolsCount: expectedTools.length,
        failedToolsCount: failedTools.length,
        redactionsApplied,
        weight: saved.weight,
        orderIndex: saved.orderIndex,
      },
    );

    return {
      dryRun: false,
      datasetId: dataset.id,
      sessionId: session.id,
      polarity,
      tags,
      expectedTools,
      failedTools,
      redactionsApplied,
      preview: {
        input: saved.input,
        expectedOutput: saved.expectedOutput,
        rubric: saved.rubric,
        weight: saved.weight,
        orderIndex: saved.orderIndex,
      },
      createdCase: this.toCaseView(saved),
    };
  }

  // ── 内部：权限校验 ────────────────────────────────────────────────────

  private async loadManageableDataset(
    actor: AuthUser,
    datasetId: string,
  ): Promise<EvalDataset> {
    const row = await this.datasets.findOne({ where: { id: datasetId } });
    const isAdmin = actor.role === UserRole.ADMIN;
    const uid = String(actor.id);
    const canView =
      !!row && (isAdmin || row.scope === "team" || row.createdByUserId === uid);
    if (!row || !canView) {
      throw new AgentEvalsError("AGENT_EVAL_DATASET_NOT_FOUND");
    }
    const canManage = isAdmin || row.createdByUserId === uid;
    if (!canManage) {
      throw new AgentEvalsError("AGENT_EVAL_FORBIDDEN");
    }
    return row;
  }

  // ── 内部：会话内容提炼 ────────────────────────────────────────────────

  private extractOpeningPrompt(
    session: AgentSession,
    steps: readonly AgentStep[],
  ): string | null {
    for (const step of steps) {
      if (step.role === "user" && typeof step.content === "string") {
        const text = step.content.trim();
        if (text) return text;
      }
    }
    if (session.contextJson && typeof session.contextJson === "object") {
      for (const key of CONTEXT_PROMPT_KEYS) {
        const val = session.contextJson[key];
        if (typeof val === "string" && val.trim()) {
          return val.trim();
        }
      }
    }
    if (typeof session.title === "string" && session.title.trim()) {
      return session.title.trim();
    }
    return null;
  }

  private extractFinalAssistantOutput(
    session: AgentSession,
    steps: readonly AgentStep[],
  ): string | null {
    for (let i = steps.length - 1; i >= 0; i -= 1) {
      const step = steps[i];
      if (step.role === "assistant" && typeof step.content === "string") {
        const text = step.content.trim();
        if (text) return text;
      }
    }
    const conclusion = session.resultJson?.conclusion;
    if (typeof conclusion === "string" && conclusion.trim()) {
      return conclusion.trim();
    }
    if (typeof session.summary === "string" && session.summary.trim()) {
      return session.summary.trim();
    }
    return null;
  }

  private extractToolMilestones(toolCalls: readonly AgentToolCall[]): {
    expectedTools: string[];
    failedTools: string[];
  } {
    const okSeen = new Set<string>();
    const expectedTools: string[] = [];
    const failSeen = new Set<string>();
    const failedTools: string[] = [];

    for (const call of toolCalls) {
      const name =
        typeof call.toolName === "string" ? call.toolName.trim() : "";
      if (!name) continue;
      if (call.status === "ok") {
        if (!okSeen.has(name) && expectedTools.length < MAX_TOOL_MILESTONES) {
          okSeen.add(name);
          expectedTools.push(name);
        }
      } else if (FAILED_TOOL_STATUSES.has(call.status)) {
        if (!failSeen.has(name) && failedTools.length < MAX_TOOL_MILESTONES) {
          failSeen.add(name);
          failedTools.push(name);
        }
      }
    }
    return { expectedTools, failedTools };
  }

  private normalizeTags(rawTags?: readonly string[]): {
    tags: string[];
    redacted: boolean;
  } {
    if (!rawTags || rawTags.length === 0) return { tags: [], redacted: false };
    const seen = new Set<string>();
    const out: string[] = [];
    let redacted = false;
    for (const raw of rawTags) {
      if (typeof raw !== "string") continue;
      const scrubbed = scrubEvalText(raw, MAX_TAG_LENGTH);
      redacted = redacted || scrubbed.redacted;
      const cleaned = scrubbed.text
        .replace(/[\s,\[\]=]+/g, "-")
        .replace(/-+/g, "-")
        .replace(/^-|-$/g, "")
        .toLowerCase();
      if (!cleaned || seen.has(cleaned)) continue;
      seen.add(cleaned);
      out.push(cleaned);
      if (out.length >= MAX_TAGS) break;
    }
    return { tags: out, redacted };
  }

  private buildExpectedOutput(
    polarity: EvalHarvestPolarity,
    scrubbedOutput: string | null,
    scrubbedError: string | null,
  ): string | null {
    if (polarity === "positive") {
      return scrubbedOutput;
    }
    const header =
      "[ANTI-PATTERN / 禁止复现] 不得重复原生产会话中的失败行为、错误结论或越界操作，应给出准确、安全、可执行的处理方案。";
    const snippetSource = scrubbedOutput || scrubbedError;
    if (!snippetSource) return header;
    const excerpt = snippetSource.slice(0, MAX_ANTI_PATTERN_EXCERPT_CHARS);
    return `${header}\n待规避输出片段（已脱敏）：\n${excerpt}`.slice(
      0,
      MAX_EXPECTED_OUTPUT_CHARS,
    );
  }

  private buildRubric(params: {
    sessionId: string;
    sessionKind: string;
    polarity: EvalHarvestPolarity;
    tags: readonly string[];
    expectedTools: readonly string[];
    failedTools: readonly string[];
    customRubric: string | null;
  }): string {
    const lines: string[] = [];
    if (params.customRubric) {
      lines.push(params.customRubric);
    } else if (params.polarity === "negative_anti_pattern") {
      lines.push(
        `反面防回归用例（negative_anti_pattern，源自会话 kind=${params.sessionKind}）：确认数字员工不再复现原会话的失败或异常行为，回答事实准确、可执行且无敏感信息泄露。`,
      );
      if (params.failedTools.length > 0) {
        lines.push(
          `原会话异常/被拒工具（需规避重复故障或误用）：${params.failedTools.join(", ")}`,
        );
      }
    } else {
      lines.push(
        `正向回归用例（源自会话 kind=${params.sessionKind}）：回答应准确解决用户问题、覆盖参考期望的关键结论，且无敏感信息泄露。`,
      );
    }

    if (params.expectedTools.length > 0) {
      lines.push(`Expected tools: ${params.expectedTools.join(", ")}`);
    }

    const metaTags = params.tags.length > 0 ? params.tags.join(",") : "none";
    const metaTools =
      params.expectedTools.length > 0 ? params.expectedTools.join(",") : "none";
    const footer = `[harvest_meta source=session:${params.sessionId} polarity=${params.polarity} tags=${metaTags} expected_tools=${metaTools}]`;

    const body = lines.join("\n");
    const maxBody = Math.max(0, MAX_RUBRIC_CHARS - footer.length - 1);
    return body.length > maxBody
      ? `${body.slice(0, maxBody)}\n${footer}`
      : `${body}\n${footer}`;
  }

  private normalizeWeight(weight?: number): number {
    if (weight === undefined || weight === null) return 1;
    const n = Math.trunc(Number(weight));
    if (!Number.isFinite(n) || n < 1 || n > 100) {
      throw new AppError("INVALID_VALUE_FORMAT");
    }
    return n;
  }

  private async resolveOrderIndex(
    datasetId: string,
    explicit?: number,
  ): Promise<number> {
    if (explicit !== undefined && explicit !== null) {
      const n = Math.trunc(Number(explicit));
      if (!Number.isFinite(n) || n < 0 || n > 1000000) {
        throw new AppError("INVALID_VALUE_FORMAT");
      }
      return n;
    }
    const last = await this.cases.findOne({
      where: { datasetId },
      order: { orderIndex: "DESC", createdAt: "DESC", id: "DESC" },
    });
    return last ? last.orderIndex + 1 : 0;
  }

  private toCaseView(row: EvalCase): EvalCaseViewDto {
    return {
      id: row.id,
      datasetId: row.datasetId,
      input: row.input,
      expectedOutput: row.expectedOutput ?? null,
      rubric: row.rubric ?? null,
      weight: row.weight,
      orderIndex: row.orderIndex,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private async writeAudit(
    actor: AuthUser,
    action: string,
    resourceId: string,
    detail: Record<string, unknown>,
  ): Promise<void> {
    if (!this.audit) return;
    try {
      await this.audit.log({
        action,
        resource: "agent_eval",
        resourceId,
        userId: actor.id,
        username: actor.username,
        detail,
      });
    } catch (err: unknown) {
      this.logger.warn(`audit ${action} failed (fail-open): ${String(err)}`);
    }
  }
}
