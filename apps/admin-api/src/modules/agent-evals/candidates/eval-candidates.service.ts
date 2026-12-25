import { randomUUID } from "node:crypto";
import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository, type FindOptionsWhere } from "typeorm";

import { AuditService } from "../../audit/audit.service";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import {
  clampPage,
  clampPageSize,
} from "../../../common/utils/pagination-bounds.util";
import { isUniqueViolation } from "../../../common/utils/pg-unique-violation.util";
import { sanitizeNotificationText } from "../../notification/sanitize-notification-text.util";
import { UserRole } from "../../users/entities/user.entity";
import { AgentFeedback } from "../../agent-feedback/entities/agent-feedback.entity";
import { UserFeedback } from "../../user-feedback/entities/user-feedback.entity";
import { AgentEvalsError } from "../agent-evals.errors";
import { EvalCandidateError } from "./eval-candidate.errors";
import { EvalCandidate } from "../entities/eval-candidate.entity";
import { EvalCase } from "../entities/eval-case.entity";
import { EvalDataset } from "../entities/eval-dataset.entity";
import type {
  AcceptEvalCandidateDto,
  EvalCandidateListDto,
  EvalCandidateSourceDistributionDto,
  EvalCandidateViewDto,
  FromFeedbackCandidatesDto,
  FromFeedbackCandidatesResultDto,
  ListEvalCandidatesQueryDto,
} from "./dto/eval-candidate.dto";

const DEFAULT_FEEDBACK_SCAN_LIMIT = 100;
const MAX_SUMMARY_CHARS = 500;
const MAX_CITED_CHARS = 300;
const DEFAULT_DATASET_NAME = "线上失败候选池";

interface CandidateSeed {
  source: "feedback";
  sourceId: string;
  sessionId: string | null;
  problemSummary: string;
  citedText: string | null;
  reasonCode: string | null;
  createdByUserId: string | null;
}

/**
 * Wave 16（W16-12）：线上失败 → 评测候选池服务。
 *
 * - `fromFeedback` 扫描 `agent_feedback` 差评与 `user_feedback` 缺陷反馈，
 *   统一经既有脱敏规则处理摘要与引用后按 `(source, sourceId)` 幂等落库；
 * - `list` 支持状态 / 来源过滤与全池来源分布统计；
 * - `accept` 在事务内锁定候选行，按评测用例必填字段构造并写入一条 `eval_case`，
 *   回写 `status=accepted` 与 `acceptedCaseId`；重复调用幂等返回既有结果；
 * - `reject` 将 pending 候选标记为 rejected；状态冲突返回 409。
 *
 * 审计 action 统一 `agent_eval.candidate_created|accepted|rejected`，detail 只含
 * 来源标识与 ids，不携带任何反馈原文或摘要。
 */
@Injectable()
export class EvalCandidatesService {
  private readonly logger = new Logger(EvalCandidatesService.name);

  constructor(
    @InjectRepository(EvalCandidate)
    private readonly candidates: Repository<EvalCandidate>,
    @InjectRepository(EvalDataset)
    private readonly datasets: Repository<EvalDataset>,
    private readonly dataSource: DataSource,
    @Optional()
    private readonly audit: AuditService | null = null,
  ) {}

  /** 从差评反馈幂等生成候选；返回新建与跳过数量。 */
  async fromFeedback(
    user: AuthUser,
    dto: Partial<FromFeedbackCandidatesDto> = {},
  ): Promise<FromFeedbackCandidatesResultDto> {
    this.assertAdmin(user);
    const limit = dto.limit ?? DEFAULT_FEEDBACK_SCAN_LIMIT;
    const uid = String(user.id);

    const [agentRows, userRows] = await Promise.all([
      this.dataSource.getRepository(AgentFeedback).find({
        where: { rating: "down" },
        order: { createdAt: "DESC", id: "DESC" },
        take: limit,
      }),
      this.dataSource.getRepository(UserFeedback).find({
        where: { category: "bug" },
        order: { createdAt: "DESC", id: "DESC" },
        take: limit,
      }),
    ]);

    const seeds: CandidateSeed[] = [
      ...agentRows.map((row): CandidateSeed => {
        const reasonCode = row.reasonTags?.[0] ?? null;
        const rawSummary = row.comment?.trim()
          ? `AI 回答差评：${row.comment.trim()}`
          : reasonCode
            ? `AI 回答差评（原因：${row.reasonTags.join(", ")}）`
            : `AI 回答差评（消息：${row.messageRef ?? "未知"}）`;
        return {
          source: "feedback",
          sourceId: `agent_feedback:${row.id}`,
          sessionId: row.sessionId ?? null,
          problemSummary: this.sanitizeAndCap(rawSummary, MAX_SUMMARY_CHARS),
          citedText: this.sanitizeOptional(row.comment, MAX_CITED_CHARS),
          reasonCode,
          createdByUserId: uid,
        };
      }),
      ...userRows.map((row): CandidateSeed => ({
        source: "feedback",
        sourceId: `user_feedback:${row.id}`,
        sessionId: null,
        problemSummary: this.sanitizeAndCap(
          `反馈箱问题：${row.title}`,
          MAX_SUMMARY_CHARS,
        ),
        citedText: this.sanitizeOptional(row.content, MAX_CITED_CHARS),
        reasonCode: row.category,
        createdByUserId: uid,
      })),
    ];

    let created = 0;
    let skipped = 0;
    for (const seed of seeds) {
      const existing = await this.candidates.findOne({
        where: { source: seed.source, sourceId: seed.sourceId },
      });
      if (existing) {
        skipped += 1;
        continue;
      }
      const now = new Date();
      const row = this.candidates.create({
        id: randomUUID(),
        ...seed,
        status: "pending",
        acceptedCaseId: null,
        createdAt: now,
        updatedAt: now,
      });
      try {
        await this.candidates.insert(row);
        created += 1;
        await this.writeAudit(user, "agent_eval.candidate_created", row.id, {
          source: row.source,
          sourceId: row.sourceId,
          reasonCode: row.reasonCode,
        });
      } catch (err: unknown) {
        if (isUniqueViolation(err)) {
          skipped += 1;
          continue;
        }
        throw err;
      }
    }
    return { created, skipped };
  }

  /** 分页列出候选（状态 / 来源过滤）+ 全池来源分布统计。 */
  async list(
    user: AuthUser,
    query: Partial<ListEvalCandidatesQueryDto> = {},
  ): Promise<EvalCandidateListDto> {
    this.assertAdmin(user);
    const page = clampPage(query.page);
    const pageSize = clampPageSize(query.pageSize);
    const where: FindOptionsWhere<EvalCandidate> = {};
    if (query.status) where.status = query.status;
    if (query.source) where.source = query.source;

    const [rows, total] = await this.candidates.findAndCount({
      where,
      order: { createdAt: "DESC", id: "DESC" },
      skip: (page - 1) * pageSize,
      take: pageSize,
    });
    const production = await this.candidates.count({
      where: { source: "production" },
    });
    const feedback = await this.candidates.count({
      where: { source: "feedback" },
    });
    const distribution: EvalCandidateSourceDistributionDto = {
      production,
      feedback,
      total: production + feedback,
    };
    return {
      items: rows.map((row) => this.toView(row)),
      total,
      page,
      pageSize,
      totalPages: Math.ceil(total / pageSize),
      distribution,
    };
  }

  /** 接受候选：事务内生成一条 eval_case 并回写状态，重复调用幂等。 */
  async accept(
    user: AuthUser,
    id: string,
    dto: Partial<AcceptEvalCandidateDto> = {},
  ): Promise<EvalCandidateViewDto> {
    this.assertAdmin(user);
    const current = await this.loadCandidate(id);
    if (current.status === "accepted" && current.acceptedCaseId) {
      return this.toView(current);
    }
    if (current.status !== "pending") {
      throw new EvalCandidateError("EVAL_CANDIDATE_INVALID_STATE", {
        status: current.status,
      });
    }

    const dataset = await this.resolveDataset(user, dto.datasetId);
    const caseFields = this.buildCaseFields(current);
    const saved = await this.dataSource.transaction(async (manager) => {
      const candRepo = manager.getRepository(EvalCandidate);
      const caseRepo = manager.getRepository(EvalCase);
      const locked = await candRepo.findOne({
        where: { id },
        lock: { mode: "pessimistic_write" },
      });
      if (!locked) throw new EvalCandidateError("EVAL_CANDIDATE_NOT_FOUND");
      if (locked.status === "accepted" && locked.acceptedCaseId) return locked;
      if (locked.status !== "pending") {
        throw new EvalCandidateError("EVAL_CANDIDATE_INVALID_STATE", {
          status: locked.status,
        });
      }

      const last = await caseRepo.findOne({
        where: { datasetId: dataset.id },
        order: { orderIndex: "DESC", createdAt: "DESC", id: "DESC" },
      });
      const now = new Date();
      const caseRow = caseRepo.create({
        id: randomUUID(),
        datasetId: dataset.id,
        ...caseFields,
        weight: 1,
        orderIndex: last ? last.orderIndex + 1 : 0,
        createdAt: now,
        updatedAt: now,
      });
      await caseRepo.insert(caseRow);
      const updated = await candRepo.update(
        { id, status: "pending" },
        { status: "accepted", acceptedCaseId: caseRow.id, updatedAt: now },
      );
      if (!updated.affected) {
        throw new EvalCandidateError("EVAL_CANDIDATE_INVALID_STATE", {
          status: "pending",
        });
      }
      return (
        (await candRepo.findOne({ where: { id } })) ?? {
          ...locked,
          status: "accepted" as const,
          acceptedCaseId: caseRow.id,
          updatedAt: now,
        }
      );
    });

    await this.writeAudit(user, "agent_eval.candidate_accepted", saved.id, {
      source: saved.source,
      sourceId: saved.sourceId,
      caseId: saved.acceptedCaseId,
    });
    return this.toView(saved);
  }

  /** 驳回候选（幂等；已接受不可驳回）。 */
  async reject(user: AuthUser, id: string): Promise<EvalCandidateViewDto> {
    this.assertAdmin(user);
    const current = await this.loadCandidate(id);
    if (current.status === "rejected") return this.toView(current);
    if (current.status !== "pending") {
      throw new EvalCandidateError("EVAL_CANDIDATE_INVALID_STATE", {
        status: current.status,
      });
    }
    const updated = await this.candidates.update(
      { id, status: "pending" },
      { status: "rejected", updatedAt: new Date() },
    );
    if (!updated.affected) {
      throw new EvalCandidateError("EVAL_CANDIDATE_INVALID_STATE", {
        status: "pending",
      });
    }
    const saved = (await this.candidates.findOne({ where: { id } })) ?? {
      ...current,
      status: "rejected" as const,
    };
    await this.writeAudit(user, "agent_eval.candidate_rejected", saved.id, {
      source: saved.source,
      sourceId: saved.sourceId,
    });
    return this.toView(saved);
  }

  private assertAdmin(user: AuthUser): void {
    if (user.role !== UserRole.ADMIN) {
      throw new EvalCandidateError("EVAL_CANDIDATE_FORBIDDEN");
    }
  }

  private async loadCandidate(id: string): Promise<EvalCandidate> {
    const row = await this.candidates.findOne({ where: { id } });
    if (!row) throw new EvalCandidateError("EVAL_CANDIDATE_NOT_FOUND");
    return row;
  }

  /** 先脱敏再截断（与全仓 sanitize 口径一致：截断不得发生在打码之前）。 */
  private sanitizeAndCap(raw: string, maxChars: number): string {
    const sanitized = sanitizeNotificationText(raw ?? "").trim();
    return sanitized.slice(0, maxChars) || "线上反馈差评（无摘要）";
  }

  /** 可选片段：脱敏截断后为空则返回 null，不伪造引用内容。 */
  private sanitizeOptional(
    raw: string | null | undefined,
    maxChars: number,
  ): string | null {
    const sanitized = sanitizeNotificationText(raw ?? "").trim();
    return sanitized ? sanitized.slice(0, maxChars) : null;
  }

  /** 显式 datasetId 时校验可见/可管理；否则复用团队评测集或自动建一个。 */
  private async resolveDataset(
    user: AuthUser,
    datasetId?: string,
  ): Promise<EvalDataset> {
    const uid = String(user.id);
    if (datasetId) {
      const row = await this.datasets.findOne({ where: { id: datasetId } });
      if (!row) throw new AgentEvalsError("AGENT_EVAL_DATASET_NOT_FOUND");
      // 本 controller 仅 ADMIN 可达；ADMIN 在 AgentEvalsService 里对所有
      // 评测集（含他人 private）都有管理权，故此处只校验存在性。
      return row;
    }
    const existing = await this.datasets.findOne({
      where: { scope: "team" },
      order: { createdAt: "ASC", id: "ASC" },
    });
    if (existing) return existing;

    const now = new Date();
    const created = this.datasets.create({
      id: randomUUID(),
      name: DEFAULT_DATASET_NAME,
      description: "线上失败候选池接受后自动生成的评测用例",
      scope: "team",
      createdByUserId: uid,
      createdAt: now,
      updatedAt: now,
    });
    try {
      await this.datasets.insert(created);
      return created;
    } catch (err: unknown) {
      if (isUniqueViolation(err)) {
        const byName = await this.datasets.findOne({
          where: { name: DEFAULT_DATASET_NAME },
        });
        if (byName) return byName;
      }
      throw err;
    }
  }

  /** 从候选摘要生成 eval_case 的必填/可选字段，并显式标注来源。 */
  private buildCaseFields(row: EvalCandidate): {
    input: string;
    expectedOutput: string;
    rubric: string;
  } {
    const origin = `${row.source}:${row.sourceId}`;
    const quoted = row.citedText ? `\n引用（已脱敏）：${row.citedText}` : "";
    const input = `【候选来源 ${origin}】${row.problemSummary}${quoted}`.slice(
      0,
      4000,
    );
    const expectedOutput = (
      `【源自 ${origin}】针对该线上失败给出准确、可执行的回答或处理方式，` +
      `不重复已知错误，不泄露敏感信息。`
    ).slice(0, 2000);
    const rubric =
      `【源自 ${origin}】` +
      (row.reasonCode ? `重点核验原因码 ${row.reasonCode}；` : "") +
      `事实准确、可执行、无敏感信息泄露，符合线上失败修复预期。`;
    return { input, expectedOutput, rubric };
  }

  private toView(row: EvalCandidate): EvalCandidateViewDto {
    return {
      id: row.id,
      source: row.source,
      sourceId: row.sourceId,
      sessionId: row.sessionId ?? null,
      problemSummary: row.problemSummary,
      citedText: row.citedText ?? null,
      reasonCode: row.reasonCode ?? null,
      status: row.status,
      acceptedCaseId: row.acceptedCaseId ?? null,
      createdByUserId: row.createdByUserId ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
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
        resource: "agent_eval",
        resourceId,
        userId: user.id,
        username: user.username,
        detail,
      });
    } catch (err: unknown) {
      this.logger.warn(`audit ${action} failed (fail-open): ${String(err)}`);
    }
  }
}
