import { createHash, randomUUID } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { LessThanOrEqual, type Repository } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { RuntimeSecretScrubber } from "../../../common/utils/runtime-secret-scrubber.util";
import { getEnvVar } from "../../../config/env";
import { AgentSessionService } from "../runtime/agent-session.service";
import {
  assertAgentSessionAccess,
  canAccessAgentSession,
} from "../runtime/agent-session-ownership";
import { shapeToolResultForModel } from "../tools/tool-result-shaping";
import { AgentSpillArtifact } from "./entities/agent-spill-artifact.entity";
import { spillError } from "./spill.errors";
import {
  AGENT_SPILL_DIR_ENV,
  AGENT_SPILL_MAX_CHARS_ENV,
  AGENT_SPILL_TTL_MS_ENV,
  SPILL_DEFAULT_DIR_NAME,
  SPILL_DEFAULT_MAX_CHARS,
  SPILL_DEFAULT_TTL_MS,
  SPILL_RETRIEVAL_HINT,
  assertSpillDirectory,
  buildSpillLocator,
  extractSpillArtifactId,
  isSpillArtifactId,
  normalizeSpillMaxChars,
  parseSpillLocator,
  shouldSpill,
  sliceSpillText,
  spillArtifactPath,
  type SpillSliceOptions,
  type SpillSliceResult,
} from "./spill.util";

/** `maybeSpillToolOutput` 的默认溢写字符阈值（超过即自动落盘落库）。 */
export const SPILL_TOOL_OUTPUT_DEFAULT_THRESHOLD_CHARS = 4096;
const SPILL_TOOL_PREVIEW_MAX_CHARS = 2000;
const SPILL_TOOL_PREVIEW_MIN_CHARS = 80;

/** saveText 的入参（`toolCallId` / `toolName` 只做展示与追溯，不参与鉴权）。 */
export interface SaveSpillTextInput {
  toolCallId?: string | null;
  toolName?: string | null;
  content: string;
  /** 可选：覆写本次调用的溢写字符阈值（默认走服务配置/环境变量）。 */
  maxChars?: number;
}

export interface SaveSpillTextResult {
  id: string;
  locator: string;
  bytes: number;
  sha256: string;
  retrievalHint: string;
}

/** 运行期工具 `read_spill` 会话内回读的返回载荷。 */
export interface ReadSpillForSessionResult extends SpillSliceResult {
  id: string;
  locator: string;
  toolName: string | null;
  toolCallId: string | null;
  bytes: number;
}

/** `maybeSpillToolOutput` 的返回载荷（可直接接入工具观察结果与持久化标记）。 */
export interface MaybeSpillToolOutputResult {
  /** 回给模型的最终文本（未超阈值为原文；溢写成功为首尾预览 + [SPILL:<id>] + 检索提示；失败为原首尾裁剪）。 */
  content: string;
  /** 是否发生了裁剪或溢写。 */
  truncated: boolean;
  /** 是否成功溢写落盘落库。 */
  spilled: boolean;
  /** 溢写记录 UUID（未溢写或 fail-open 回落时为 null）。 */
  spillId: string | null;
  /** 溢写定位符 `[SPILL:<id>]`（未溢写或 fail-open 回落时为 null）。 */
  locator: string | null;
  /** 原始工具输出字符数。 */
  totalChars: number;
}

/** 可选的注入配置（单测用；生产走环境变量与默认值）。 */
export interface AgentSpillServiceOptions {
  baseDir?: string;
  maxChars?: number;
  ttlMs?: number;
  now?: () => Date;
}

/**
 * Wave 21（w21-spill）：大工具结果溢写存储服务。
 *
 * - `saveText`：字符数超过阈值时先做统一机密脱敏再写进受控目录（目录 0700、文件 0600、
 *   路径只按 UUID id 派生），落一条 `agent_spill_artifacts` 记录；不超过阈值
 *   返回 null（调用方保持内联原样）。
 * - `readByLocator`：先按 id 查表，再校验会话归属（ADMIN 全量 / USER 仅本人，
 *   无权与不存在同形 404），最后按 offset/limit/grep 分页读文件。
 * - `sweepExpired`：删除 `expiresAt <= now` 的文件与 DB 行，返回清理条数。
 */
@Injectable()
export class AgentSpillService {
  private readonly logger = new Logger(AgentSpillService.name);
  private readonly scrubber = new RuntimeSecretScrubber();

  constructor(
    @InjectRepository(AgentSpillArtifact)
    private readonly artifacts: Repository<AgentSpillArtifact>,
    private readonly sessions: AgentSessionService,
    @Optional() private readonly options?: AgentSpillServiceOptions | null,
  ) {}

  private resolveNow(): Date {
    return this.options?.now?.() ?? new Date();
  }

  private resolveMaxChars(): number {
    if (this.options?.maxChars !== undefined) {
      return normalizeSpillMaxChars(this.options.maxChars);
    }
    const raw = getEnvVar(AGENT_SPILL_MAX_CHARS_ENV);
    if (typeof raw === "string" && raw.trim() !== "") {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed >= 0) return Math.floor(parsed);
    }
    return SPILL_DEFAULT_MAX_CHARS;
  }

  private resolveTtlMs(): number {
    if (this.options?.ttlMs !== undefined && this.options.ttlMs >= 0) {
      return this.options.ttlMs;
    }
    const raw = getEnvVar(AGENT_SPILL_TTL_MS_ENV);
    if (typeof raw === "string" && raw.trim() !== "") {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed >= 0) return parsed;
    }
    return SPILL_DEFAULT_TTL_MS;
  }

  /**
   * 受控目录：`process.env.AGENT_SPILL_DIR || path.join(os.tmpdir(), "acf-agent-spill")`。
   * 直读 env 经 src/config/env.ts 的 getEnvVar() 收口（ARCH-27 规约）。
   */
  private resolveBaseDir(): string {
    const configured = this.options?.baseDir ?? getEnvVar(AGENT_SPILL_DIR_ENV);
    const raw =
      typeof configured === "string" && configured.trim() !== ""
        ? configured.trim()
        : path.join(os.tmpdir(), SPILL_DEFAULT_DIR_NAME);
    try {
      return assertSpillDirectory(raw);
    } catch (error) {
      this.logger.warn(
        `溢写目录配置无效：${error instanceof Error ? error.message : String(error)}`,
      );
      throw spillError("SPILL_DIRECTORY_INVALID");
    }
  }

  private async ensureSpillDirectory(): Promise<string> {
    const directory = this.resolveBaseDir();
    try {
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      const stat = await fs.lstat(directory);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new Error("溢写目录不是目录");
      }
      await fs.chmod(directory, 0o700);
    } catch (error) {
      this.logger.warn(
        `准备溢写目录失败：${error instanceof Error ? error.message : String(error)}`,
      );
      throw spillError("SPILL_STORAGE_FAILED");
    }
    return directory;
  }

  private async writeSpillFile(
    filePath: string,
    content: string,
  ): Promise<void> {
    try {
      // wx：独占创建，已有同名文件（或被人预置的符号链接）直接失败，绝不跟随。
      await fs.writeFile(filePath, content, {
        encoding: "utf8",
        mode: 0o600,
        flag: "wx",
      });
      await fs.chmod(filePath, 0o600);
    } catch (error) {
      try {
        await fs.rm(filePath, { force: true });
      } catch {
        // 清理失败不覆盖原始错误。
      }
      this.logger.warn(
        `写入溢写文件失败：${error instanceof Error ? error.message : String(error)}`,
      );
      throw spillError("SPILL_STORAGE_FAILED");
    }
  }

  private normalizeOptionalLabel(value: unknown): string | null {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    if (!trimmed) return null;
    return trimmed.slice(0, 128);
  }

  private async assertSessionAccess(
    sessionId: string,
    viewer?: AuthUser | null,
  ): Promise<void> {
    const session = await this.sessions.requireById(sessionId);
    // Wave 41（r77 B-1）：保存溢写属写操作，交接接收人只读不可写。
    assertAgentSessionAccess(viewer, session, { mode: "write" });
  }

  private async assertArtifactAccess(
    row: AgentSpillArtifact,
    viewer?: AuthUser | null,
    mode: "read" | "write" = "read",
  ): Promise<void> {
    let session: { id: string; createdBy?: string | null };
    try {
      session = await this.sessions.requireById(row.sessionId);
    } catch {
      throw spillError("SPILL_NOT_FOUND");
    }
    if (!canAccessAgentSession(viewer, session, { mode })) {
      // 与不存在同形：不泄露别的会话是否有这条溢写。
      throw spillError("SPILL_NOT_FOUND");
    }
  }

  private artifactPathOrThrow(id: string): string {
    return spillArtifactPath(this.resolveBaseDir(), id);
  }

  private async readArtifactText(row: AgentSpillArtifact): Promise<string> {
    const expected = this.artifactPathOrThrow(row.id);
    if (path.resolve(String(row.path ?? "")) !== expected) {
      // 路径只认按 id 派生的受控路径；库里的 path 被篡改也不跟着走。
      throw spillError("SPILL_NOT_FOUND");
    }
    try {
      return await fs.readFile(expected, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw spillError("SPILL_NOT_FOUND");
      }
      this.logger.warn(
        `读取溢写文件失败：${error instanceof Error ? error.message : String(error)}`,
      );
      throw spillError("SPILL_STORAGE_FAILED");
    }
  }

  /**
   * 保存一段文本：未超过阈值返回 null；否则经统一机密脱敏后全文落盘 + 落库。
   * 返回的 `locator` 是模型可读的 `[SPILL:<id>]`，`retrievalHint` 指导模型用
   * read_spill 按需读取。
   */
  async saveText(
    sessionId: string,
    input: SaveSpillTextInput,
    viewer?: AuthUser | null,
  ): Promise<SaveSpillTextResult | null> {
    await this.assertSessionAccess(sessionId, viewer);
    if (!input || typeof input.content !== "string") {
      throw spillError("SPILL_INVALID_CONTENT");
    }
    const rawContent = input.content;
    const effectiveMaxChars =
      input.maxChars !== undefined
        ? normalizeSpillMaxChars(input.maxChars)
        : this.resolveMaxChars();
    if (!shouldSpill(rawContent, { maxChars: effectiveMaxChars })) {
      return null;
    }

    // 纵深防御：落盘前统一脱敏（底层复用全仓唯一 sanitizeSecrets），确保任何明文密钥/Token 绝不写入磁盘。
    const content = this.scrubber.scrub(rawContent);

    const id = randomUUID();
    const sha256 = createHash("sha256").update(content, "utf8").digest("hex");
    const bytes = Buffer.byteLength(content, "utf8");
    const directory = await this.ensureSpillDirectory();
    const filePath = spillArtifactPath(directory, id);
    await this.writeSpillFile(filePath, content);

    const now = this.resolveNow();
    const expiresAt = new Date(now.getTime() + this.resolveTtlMs());
    const row = this.artifacts.create({
      id,
      sessionId,
      toolCallId: this.normalizeOptionalLabel(input.toolCallId),
      toolName: this.normalizeOptionalLabel(input.toolName),
      path: filePath,
      bytes,
      sha256,
      expiresAt,
    });
    try {
      // adr-026-exempt: 新建溢写登记行的首次 insert，无前置状态可断言
      await this.artifacts.save(row);
    } catch (error) {
      try {
        await fs.rm(filePath, { force: true });
      } catch {
        // 清理失败不覆盖原始错误。
      }
      this.logger.warn(
        `写入溢写记录失败：${error instanceof Error ? error.message : String(error)}`,
      );
      throw spillError("SPILL_STORAGE_FAILED");
    }

    return {
      id,
      locator: buildSpillLocator(id),
      bytes,
      sha256,
      retrievalHint: SPILL_RETRIEVAL_HINT,
    };
  }

  /**
   * 按定位符读取：id 查表 → 会话归属校验 → 读文件 → 分页 / grep。
   * 未知 id、别的会话的 id、已过期的 id 一律同形 SPILL_NOT_FOUND。
   */
  async readByLocator(
    locator: string,
    options: SpillSliceOptions = {},
    viewer?: AuthUser | null,
  ): Promise<SpillSliceResult> {
    const id = parseSpillLocator(locator);
    if (!id || !isSpillArtifactId(id)) {
      throw spillError("SPILL_INVALID_LOCATOR");
    }
    const row = await this.artifacts.findOne({ where: { id } });
    if (!row) throw spillError("SPILL_NOT_FOUND");
    await this.assertArtifactAccess(row, viewer);
    if (
      row.expiresAt &&
      new Date(row.expiresAt).getTime() <= this.resolveNow().getTime()
    ) {
      throw spillError("SPILL_NOT_FOUND");
    }
    const text = await this.readArtifactText(row);
    try {
      return sliceSpillText(text, options);
    } catch (error) {
      if (error instanceof RangeError) {
        throw spillError("SPILL_INVALID_READ_OPTIONS");
      }
      throw error;
    }
  }

  /**
   * 运行期工具 `read_spill` 专用回读入口：严格按 `(id, sessionId)` 绑定当前会话，
   * 杜绝跨会话读取。未知 id、属于其它会话的 id、或已过期的 id 一律同形抛出
   * `SPILL_NOT_FOUND`（不泄露存在性）。
   */
  async readForSession(
    sessionId: string,
    locatorOrId: string,
    options: SpillSliceOptions = {},
  ): Promise<ReadSpillForSessionResult> {
    const normalizedSessionId =
      typeof sessionId === "string" ? sessionId.trim() : "";
    if (!normalizedSessionId) {
      throw spillError("SPILL_NOT_FOUND");
    }
    const id = extractSpillArtifactId(locatorOrId);
    if (!id) {
      throw spillError("SPILL_INVALID_LOCATOR");
    }
    const row = await this.artifacts.findOne({
      where: { id, sessionId: normalizedSessionId },
    });
    if (!row || row.sessionId !== normalizedSessionId) {
      throw spillError("SPILL_NOT_FOUND");
    }
    if (
      row.expiresAt &&
      new Date(row.expiresAt).getTime() <= this.resolveNow().getTime()
    ) {
      throw spillError("SPILL_NOT_FOUND");
    }
    const text = await this.readArtifactText(row);
    let sliced: SpillSliceResult;
    try {
      sliced = sliceSpillText(text, options);
    } catch (error) {
      if (error instanceof RangeError) {
        throw spillError("SPILL_INVALID_READ_OPTIONS");
      }
      throw error;
    }
    return {
      ...sliced,
      id: row.id,
      locator: buildSpillLocator(row.id),
      toolName: row.toolName ?? null,
      toolCallId: row.toolCallId ?? null,
      bytes: row.bytes,
    };
  }

  /**
   * 工具输出溢写便捷入口（供 `ToolExecutorService` 在终局整形后调用）：
   * - `outputText.length <= thresholdChars` ⇒ 原样内联返回（零磁盘/DB 开销）；
   * - 超过阈值 ⇒ 自动落盘 + 落库 `agent_spill_artifacts`，返回首尾预览 +
   *   `[SPILL:<id>]` 定位标记与 `read_spill` 检索提示；
   * - 落盘/落库任意环节失败 ⇒ warn 并 **fail-open** 回落既有 `shapeToolResultForModel`
   *   首尾裁剪，绝不阻断工具主链路。
   */
  async maybeSpillToolOutput(
    sessionId: string,
    stepId: string | null | undefined,
    toolCallId: string | null | undefined,
    toolName: string | null | undefined,
    outputText: string,
    thresholdChars: number = SPILL_TOOL_OUTPUT_DEFAULT_THRESHOLD_CHARS,
  ): Promise<MaybeSpillToolOutputResult> {
    const text =
      typeof outputText === "string" ? outputText : String(outputText ?? "");
    const threshold =
      typeof thresholdChars === "number" &&
      Number.isFinite(thresholdChars) &&
      thresholdChars > 0
        ? Math.floor(thresholdChars)
        : SPILL_TOOL_OUTPUT_DEFAULT_THRESHOLD_CHARS;

    if (text.length <= threshold) {
      return {
        content: text,
        truncated: false,
        spilled: false,
        spillId: null,
        locator: null,
        totalChars: text.length,
      };
    }

    const safeText = this.scrubber.scrub(text);
    const fallbackMaxChars = Math.min(threshold, SPILL_TOOL_PREVIEW_MAX_CHARS);
    const previewBudget = Math.min(
      SPILL_TOOL_PREVIEW_MAX_CHARS,
      Math.max(
        Math.min(threshold, SPILL_TOOL_PREVIEW_MIN_CHARS),
        Math.floor(threshold * 0.6),
      ),
    );

    try {
      const saved = await this.saveText(sessionId, {
        toolCallId: toolCallId ?? null,
        toolName: toolName ?? null,
        content: text,
        maxChars: threshold,
      });
      if (!saved) {
        const fallback = shapeToolResultForModel(safeText, fallbackMaxChars);
        return {
          content: fallback.content,
          truncated: fallback.truncated,
          spilled: false,
          spillId: null,
          locator: null,
          totalChars: safeText.length,
        };
      }
      const preview = shapeToolResultForModel(safeText, previewBudget);
      const toolLabel =
        typeof toolName === "string" && toolName.trim()
          ? `工具 ${toolName.trim()}`
          : "工具";
      const stepSuffix =
        typeof stepId === "string" && stepId.trim()
          ? `，step=${stepId.trim()}`
          : "";
      const content =
        `${preview.content}\n\n` +
        `[${toolLabel}输出已溢写保存（共 ${safeText.length} 字符，${saved.bytes} 字节${stepSuffix}）] ` +
        `定位符：${saved.locator}\n` +
        `${saved.retrievalHint}`;
      return {
        content,
        truncated: true,
        spilled: true,
        spillId: saved.id,
        locator: saved.locator,
        totalChars: safeText.length,
      };
    } catch (error: unknown) {
      this.logger.warn(
        `溢写超长工具输出失败，已 fail-open 回落首尾裁剪（session=${sessionId} step=${stepId ?? "-"} tool=${toolName ?? "unknown"} toolCallId=${toolCallId ?? "-"}）：${
          error instanceof Error ? error.message : String(error)
        }`,
      );
      const fallback = shapeToolResultForModel(safeText, fallbackMaxChars);
      return {
        content: fallback.content,
        truncated: fallback.truncated,
        spilled: false,
        spillId: null,
        locator: null,
        totalChars: safeText.length,
      };
    }
  }

  /** 删除一条溢写（文件 + DB 行）。归属校验与读面同一口径。 */
  async deleteById(id: string, viewer?: AuthUser | null): Promise<boolean> {
    if (!isSpillArtifactId(id)) throw spillError("SPILL_INVALID_LOCATOR");
    const row = await this.artifacts.findOne({ where: { id } });
    if (!row) throw spillError("SPILL_NOT_FOUND");
    // Wave 41（r77 B-1）：删除溢写属写操作，交接接收人只读不可删。
    await this.assertArtifactAccess(row, viewer, "write");
    await this.deleteRow(row);
    return true;
  }

  private async deleteRow(row: AgentSpillArtifact): Promise<void> {
    const filePath = this.artifactPathOrThrow(row.id);
    await fs.rm(filePath, { force: true });
    await this.artifacts.delete({ id: row.id });
  }

  /**
   * 清理过期溢写：删文件 + 删 DB 行，返回清理的条数。
   * 文件已经不存在的记录也照删（force 容忍 ENOENT）。
   */
  async sweepExpired(
    now: Date | number | string = new Date(),
  ): Promise<number> {
    const threshold = now instanceof Date ? now : new Date(now);
    if (Number.isNaN(threshold.getTime())) {
      throw new RangeError("now 必须是有效时间");
    }
    const candidates = await this.artifacts.find({
      where: { expiresAt: LessThanOrEqual(threshold) },
    });
    let count = 0;
    for (const row of candidates) {
      if (!row.expiresAt) continue;
      if (new Date(row.expiresAt).getTime() > threshold.getTime()) continue;
      try {
        await this.deleteRow(row);
        count += 1;
      } catch (error) {
        this.logger.warn(
          `清理过期溢写失败（已跳过）：${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    return count;
  }
}
