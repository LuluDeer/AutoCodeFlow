import { createHmac } from "node:crypto";
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
  Optional,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import axios from "axios";
import { DataSource, In, Repository } from "typeorm";

import { isUuidShape } from "../../common/decorators/is-uuid-shape.decorator";
import {
  DOMAIN_EVENTS,
  type AgentSessionFinishedEventPayload,
} from "../../common/events/domain-events";
import { DomainEventBus } from "../../common/services/domain-event-bus.service";
import { sanitizeLogText } from "../../common/utils/execution-summary.util";
import {
  assertAndPinHttpUrl,
  pinnedAxiosConfig,
  type PinnedHttpTarget,
} from "../../common/utils/safe-http.util";
import {
  WEBHOOK_SIGNATURE_HEADER,
  WEBHOOK_TIMESTAMP_HEADER,
} from "../../common/utils/webhook-hmac.util";
import { redactUrlForLog } from "../notification/channels/log-safe-url.util";
import {
  AlertChannel,
  NotificationService,
} from "../notification/notification.service";
import {
  CHANNEL_ROUTE_WILDCARD_CHAT_ID,
  ChannelRouteRule,
  type ChannelRoutePlatform,
} from "./entities/channel-route-rule.entity";
import {
  ChannelSessionBinding,
  type ChannelReceiptStatus,
} from "./entities/channel-session-binding.entity";

/** 单条 IM 平台回执分片安全长度上限（字符）。 */
export const CHANNEL_RECEIPT_MAX_CHUNK_CHARS = 3500;
/** 回执投递错误入库截断上限（与 `channel_session_bindings.last_receipt_error` varchar(300) 对齐）。 */
export const CHANNEL_RECEIPT_ERROR_MAX_CHARS = 300;
/** 回执 Webhook 单次 HTTP 投递超时（毫秒）。 */
export const CHANNEL_RECEIPT_HTTP_TIMEOUT_MS = 10_000;
/** 交付物清单最多展示条数，避免超长清单刷屏。 */
const MAX_DELIVERABLES_DISPLAY = 20;

/** 终态回执卡片渲染入参。 */
export interface TerminalReceiptPayload {
  sessionId: string;
  employeeName?: string | null;
  status: string;
  summary?: string | null;
  durationMs?: number | null;
  deliverableNames?: string[];
  consoleUrl?: string | null;
  platform?: ChannelRoutePlatform;
}

/** 渲染并分片后的终态回执产物。 */
export interface FormattedTerminalReceipt {
  title: string;
  markdown: string;
  chunks: string[];
  level: "info" | "warning" | "error";
}

/** `dispatchReceiptForSession` 的结构化投递结果（永不抛错）。 */
export interface ChannelReceiptDispatchResult {
  dispatched: boolean;
  bindingId?: string;
  status: "sent" | "failed" | "skipped";
  deliveryTarget: "reply_webhook" | "notification_channel" | "none";
  chunksSent: number;
  error: string | null;
}

interface StatusPresentation {
  badge: string;
  level: "info" | "warning" | "error";
}

function resolveStatusPresentation(status: string): StatusPresentation {
  const normalized = (status || "").trim().toLowerCase();
  if (normalized === "succeeded" || normalized === "completed") {
    return { badge: "✅ 已完成", level: "info" };
  }
  if (normalized === "failed" || normalized === "error") {
    return { badge: "❌ 执行失败", level: "error" };
  }
  if (normalized === "budget_exceeded") {
    return { badge: "⚠️ 超出预算", level: "warning" };
  }
  if (normalized === "aborted" || normalized === "cancelled") {
    return { badge: "⏹️ 已中止", level: "warning" };
  }
  if (normalized === "waiting_approval") {
    return { badge: "⏳ 待审批", level: "warning" };
  }
  return { badge: `ℹ️ ${normalized || "unknown"}`, level: "info" };
}

function formatDurationMs(
  durationMs: number | null | undefined,
): string | null {
  if (
    typeof durationMs !== "number" ||
    !Number.isFinite(durationMs) ||
    durationMs < 0
  ) {
    return null;
  }
  if (durationMs < 1000) {
    return `${Math.round(durationMs)}ms`;
  }
  const totalSec = durationMs / 1000;
  if (totalSec < 60) {
    return `${totalSec.toFixed(1)}s`;
  }
  const wholeSec = Math.floor(totalSec);
  const mins = Math.floor(wholeSec / 60);
  const remSec = wholeSec % 60;
  if (mins < 60) {
    return `${mins}m ${remSec}s`;
  }
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hours}h ${remMins}m`;
}

function safeConsoleUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/")) {
    return trimmed.replace(/[\s()<>]/g, encodeURIComponent);
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    return parsed.toString().replace(/[()]/g, (c) => encodeURIComponent(c));
  } catch {
    return null;
  }
}

/**
 * 按行/段落边界做安全分片，确保每一片长度严格 ≤ `maxChars`（默认 3500）。
 * 多片场景自动附加分片标识 `*(第 i/N 段)*` 并把分片标识计入长度上限内。
 */
export function splitReceiptMarkdownChunks(
  markdown: string,
  maxChars = CHANNEL_RECEIPT_MAX_CHUNK_CHARS,
): string[] {
  const limit = Math.max(
    200,
    Math.min(maxChars, CHANNEL_RECEIPT_MAX_CHUNK_CHARS),
  );
  const text = markdown.trim();
  if (!text) return [""];
  if (text.length <= limit) return [text];

  // 预留分片页眉空间（如 `*(第 10/10 段)*\n`）
  const headerReserve = 24;
  const bodyLimit = Math.max(120, limit - headerReserve);

  const rawChunks: string[] = [];
  let cursor = 0;

  while (cursor < text.length) {
    const remaining = text.length - cursor;
    if (remaining <= bodyLimit) {
      rawChunks.push(text.slice(cursor).trim());
      break;
    }

    const windowEnd = cursor + bodyLimit;
    const slice = text.slice(cursor, windowEnd);

    // 优先在双换行（段落）断行，其次单换行，最后硬切
    let cut = slice.lastIndexOf("\n\n");
    if (cut < Math.floor(bodyLimit * 0.4)) {
      cut = slice.lastIndexOf("\n");
    }
    if (cut < Math.floor(bodyLimit * 0.3)) {
      cut = bodyLimit;
    }

    const part = text.slice(cursor, cursor + cut).trim();
    if (part.length > 0) {
      rawChunks.push(part);
    }
    cursor += cut;
    while (cursor < text.length && text[cursor] === "\n") {
      cursor += 1;
    }
  }

  if (rawChunks.length <= 1) {
    return rawChunks.length === 1 ? [rawChunks[0].slice(0, limit)] : [""];
  }

  const total = rawChunks.length;
  return rawChunks.map((chunk, idx) => {
    const prefix = `*(第 ${idx + 1}/${total} 段)*\n`;
    const available = Math.max(1, limit - prefix.length);
    return `${prefix}${chunk.slice(0, available)}`;
  });
}

/**
 * 渲染结构化数字员工终态回执 Markdown 卡片并按平台安全长度（≤ 3500 字符）分片。
 */
export function formatTerminalReceiptMarkdown(
  input: TerminalReceiptPayload,
): FormattedTerminalReceipt {
  const presentation = resolveStatusPresentation(input.status);
  const employeeLabel = (input.employeeName ?? "").trim() || "数字员工";
  const durationLabel = formatDurationMs(input.durationMs);
  const summaryText =
    (input.summary ?? "").trim() || "（本次会话未产生文本结论摘要）";
  const deliverables = (input.deliverableNames ?? [])
    .map((d) => (typeof d === "string" ? d.trim() : ""))
    .filter((d) => d.length > 0);
  const consoleLink = safeConsoleUrl(input.consoleUrl);

  const lines: string[] = [
    `### ${presentation.badge} · ${employeeLabel}`,
    "",
    `- **会话 ID**: \`${input.sessionId}\``,
    `- **执行状态**: ${presentation.badge}`,
  ];
  if (durationLabel) {
    lines.push(`- **总耗时**: ${durationLabel}`);
  }

  lines.push("", "#### 结论摘要", summaryText);

  if (deliverables.length > 0) {
    lines.push("", "#### 交付物清单");
    const visible = deliverables.slice(0, MAX_DELIVERABLES_DISPLAY);
    for (const item of visible) {
      lines.push(`- ${item}`);
    }
    if (deliverables.length > MAX_DELIVERABLES_DISPLAY) {
      lines.push(
        `- … 其余 ${deliverables.length - MAX_DELIVERABLES_DISPLAY} 项请在控制台查看`,
      );
    }
  }

  if (consoleLink) {
    lines.push("", `🔗 [在控制台查看完整会话与交付物](${consoleLink})`);
  }

  const markdown = lines.join("\n");
  const chunks = splitReceiptMarkdownChunks(
    markdown,
    CHANNEL_RECEIPT_MAX_CHUNK_CHARS,
  );
  const title = `${presentation.badge} ${employeeLabel}任务回执`;

  return {
    title,
    markdown,
    chunks,
    level: presentation.level,
  };
}

function platformToAlertChannel(platform: ChannelRoutePlatform): AlertChannel {
  switch (platform) {
    case "feishu":
      return AlertChannel.FEISHU;
    case "wecom":
      return AlertChannel.WECOM;
    case "dingtalk":
      return AlertChannel.DINGTALK;
    case "slack":
      return AlertChannel.SLACK;
  }
}

function truncateReceiptError(raw: string): string {
  const cleaned = sanitizeLogText(raw).trim();
  if (cleaned.length <= CHANNEL_RECEIPT_ERROR_MAX_CHARS) {
    return cleaned;
  }
  return `${cleaned.slice(0, CHANNEL_RECEIPT_ERROR_MAX_CHARS - 3)}...`;
}

/**
 * W47-4（MA-F5）：IM 会话终态结构化回执派发器。
 *
 * 职责：
 *  1. 提供 `formatTerminalReceiptMarkdown(...)` 渲染结构化终态回执卡片并按 ≤ 3500 字符安全分片；
 *  2. `dispatchReceiptForSession(sessionId, payload)` 查找 `channel_session_bindings` 与对应规则：
 *     - 若规则配置了 `replyWebhookUrl`：出站前经 `assertAndPinHttpUrl` 做 SSRF 校验 + DNS 钉扎，
 *       禁重定向（`maxRedirects: 0`），并附带 HMAC-SHA256 签名头（与 `webhook-hmac.util.ts` 同口径）；
 *     - 否则回落 `NotificationService.sendToChannels` 向对应 IM 通知渠道投递；
 *  3. 回写 `last_receipt_status` / `last_receipt_at` / `last_receipt_error`；
 *  4. **严格 fail-open**：任何异常均被捕获记录并回写状态，永不抛错拖垮会话终态收口。
 */
@Injectable()
export class ChannelReceiptDispatcherService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(ChannelReceiptDispatcherService.name);
  private subscribed = false;

  private readonly onSessionFinished = (
    payload: AgentSessionFinishedEventPayload,
  ): void => {
    if (!payload?.sessionId) return;
    void this.handleSessionFinishedEvent(payload).catch((err: unknown) => {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `[ChannelReceiptDispatcher] session finished listener failed (fail-open): session=${payload.sessionId} — ${sanitizeLogText(message)}`,
      );
    });
  };

  constructor(
    @InjectRepository(ChannelSessionBinding)
    private readonly bindingRepo: Repository<ChannelSessionBinding>,
    @InjectRepository(ChannelRouteRule)
    private readonly ruleRepo: Repository<ChannelRouteRule>,
    @Optional()
    private readonly notifications?: NotificationService,
    @Optional()
    @InjectDataSource()
    private readonly dataSource?: DataSource,
    @Optional()
    private readonly config?: ConfigService,
    @Optional()
    private readonly eventBus?: DomainEventBus,
  ) {}

  onModuleInit(): void {
    if (!this.eventBus || this.subscribed) return;
    this.eventBus.on<AgentSessionFinishedEventPayload>(
      DOMAIN_EVENTS.AGENT_SESSION_FINISHED,
      this.onSessionFinished,
    );
    this.subscribed = true;
  }

  onModuleDestroy(): void {
    if (!this.eventBus || !this.subscribed) return;
    this.eventBus.off(
      DOMAIN_EVENTS.AGENT_SESSION_FINISHED,
      this.onSessionFinished,
    );
    this.subscribed = false;
  }

  formatTerminalReceiptMarkdown(
    input: TerminalReceiptPayload,
  ): FormattedTerminalReceipt {
    return formatTerminalReceiptMarkdown(input);
  }

  private allowPrivateNetwork(): boolean {
    return (
      this.config?.get<boolean>("notification.allowPrivateNetwork") === true
    );
  }

  private resolveWebhookSigningSecret(): string {
    return (
      this.config?.get<string>("IM_RECEIPT_WEBHOOK_SECRET") ||
      this.config?.get<string>("IM_SIGNING_SECRET") ||
      ""
    );
  }

  private async resolveEmployeeName(
    employeeId: string,
    provided?: string | null,
  ): Promise<string | null> {
    if (provided && provided.trim()) return provided.trim();
    if (!this.dataSource || !isUuidShape(employeeId)) return null;
    try {
      const rows = (await this.dataSource.query(
        `SELECT "name" FROM "employee" WHERE "id" = $1 LIMIT 1`,
        [employeeId],
      )) as Array<{ name?: unknown }>;
      const name = rows?.[0]?.name;
      return typeof name === "string" && name.trim() ? name.trim() : null;
    } catch {
      return null;
    }
  }

  private async resolveRuleForBinding(
    binding: ChannelSessionBinding,
  ): Promise<ChannelRouteRule | null> {
    const candidates =
      binding.externalChatId === CHANNEL_ROUTE_WILDCARD_CHAT_ID
        ? [CHANNEL_ROUTE_WILDCARD_CHAT_ID]
        : [binding.externalChatId, CHANNEL_ROUTE_WILDCARD_CHAT_ID];
    const rows = await this.ruleRepo.find({
      where: {
        platform: binding.platform,
        externalChatId: In(candidates),
        enabled: true,
      },
    });
    const exact = rows.find((r) => r.externalChatId === binding.externalChatId);
    if (exact) return exact;
    return (
      rows.find((r) => r.externalChatId === CHANNEL_ROUTE_WILDCARD_CHAT_ID) ??
      null
    );
  }

  private async safeUpdateReceiptState(
    binding: ChannelSessionBinding,
    status: ChannelReceiptStatus | null,
    receiptAt: Date | null,
    error: string | null,
  ): Promise<void> {
    try {
      binding.lastReceiptStatus = status;
      binding.lastReceiptAt = receiptAt;
      binding.lastReceiptError = error ? truncateReceiptError(error) : null;
      await this.bindingRepo.save(binding);
    } catch (err: unknown) {
      this.logger.warn(
        `[ChannelReceiptDispatcher] failed to persist receipt state for binding ${binding.id}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async deliverToReplyWebhook(
    webhookUrl: string,
    binding: ChannelSessionBinding,
    payload: TerminalReceiptPayload,
    formatted: FormattedTerminalReceipt,
  ): Promise<{ ok: boolean; chunksSent: number; error: string | null }> {
    let pinned: PinnedHttpTarget;
    try {
      pinned = await assertAndPinHttpUrl(webhookUrl, {
        allowPrivateNetwork: this.allowPrivateNetwork(),
      });
    } catch (err: unknown) {
      const reason = `SSRF blocked for ${redactUrlForLog(webhookUrl)}: ${err instanceof Error ? err.message : String(err)}`;
      this.logger.warn(`[ChannelReceiptDispatcher] ${reason}`);
      return { ok: false, chunksSent: 0, error: reason };
    }

    const secret = this.resolveWebhookSigningSecret();
    const pinCfg = pinnedAxiosConfig(pinned);
    let chunksSent = 0;

    try {
      for (let i = 0; i < formatted.chunks.length; i++) {
        const bodyObj = {
          event: "im.session.receipt",
          platform: binding.platform,
          externalChatId: binding.externalChatId,
          externalThreadId: binding.externalThreadId,
          sessionId: binding.sessionId,
          employeeId: binding.employeeId,
          status: payload.status,
          title: formatted.title,
          markdown: formatted.chunks[i],
          chunkIndex: i + 1,
          chunkTotal: formatted.chunks.length,
          timestamp: new Date().toISOString(),
        };
        const rawBody = JSON.stringify(bodyObj);
        const timestamp = Date.now().toString();
        const headers: Record<string, string> = {
          "Content-Type": "application/json",
          "X-AutoCodeFlow-Event": "im.session.receipt",
          [WEBHOOK_TIMESTAMP_HEADER]: timestamp,
        };
        if (secret) {
          const signature =
            "sha256=" +
            createHmac("sha256", secret)
              .update(
                Buffer.concat([
                  Buffer.from(`${timestamp}.`),
                  Buffer.from(rawBody, "utf8"),
                ]),
              )
              .digest("hex");
          headers[WEBHOOK_SIGNATURE_HEADER] = signature;
        }

        await axios.post(webhookUrl, rawBody, {
          timeout: CHANNEL_RECEIPT_HTTP_TIMEOUT_MS,
          maxRedirects: 0,
          headers,
          ...pinCfg,
          transformRequest: [(data: unknown) => data],
        });
        chunksSent += 1;
      }
      return { ok: true, chunksSent, error: null };
    } catch (err: unknown) {
      const reason = `webhook delivery failed (${redactUrlForLog(webhookUrl)}): ${err instanceof Error ? err.message : String(err)}`;
      this.logger.warn(`[ChannelReceiptDispatcher] ${reason}`);
      return { ok: false, chunksSent, error: reason };
    }
  }

  /**
   * 为已完成/终态的会话派发 IM 结构化回执。
   * 永远不抛异常，确保不会影响会话终态收口。
   */
  async dispatchReceiptForSession(
    sessionId: string,
    payload: Omit<TerminalReceiptPayload, "sessionId"> & { sessionId?: string },
  ): Promise<ChannelReceiptDispatchResult> {
    try {
      const normalizedSessionId = (sessionId || payload.sessionId || "").trim();
      if (!normalizedSessionId) {
        return {
          dispatched: false,
          status: "skipped",
          deliveryTarget: "none",
          chunksSent: 0,
          error: null,
        };
      }

      const binding = await this.bindingRepo.findOne({
        where: { sessionId: normalizedSessionId },
        order: { updatedAt: "DESC" },
      });
      if (!binding) {
        return {
          dispatched: false,
          status: "skipped",
          deliveryTarget: "none",
          chunksSent: 0,
          error: null,
        };
      }

      const rule = await this.resolveRuleForBinding(binding);
      const employeeName = await this.resolveEmployeeName(
        binding.employeeId,
        payload.employeeName,
      );
      const fullPayload: TerminalReceiptPayload = {
        ...payload,
        sessionId: normalizedSessionId,
        employeeName,
        platform: binding.platform,
      };
      const formatted = this.formatTerminalReceiptMarkdown(fullPayload);

      // 优先走规则配置的定向 replyWebhookUrl（经 SSRF + DNS pin + HMAC 签名）
      if (rule?.replyWebhookUrl) {
        await this.safeUpdateReceiptState(binding, "pending", null, null);
        const webhookOutcome = await this.deliverToReplyWebhook(
          rule.replyWebhookUrl,
          binding,
          fullPayload,
          formatted,
        );
        const now = new Date();
        if (webhookOutcome.ok) {
          await this.safeUpdateReceiptState(binding, "sent", now, null);
          return {
            dispatched: true,
            bindingId: binding.id,
            status: "sent",
            deliveryTarget: "reply_webhook",
            chunksSent: webhookOutcome.chunksSent,
            error: null,
          };
        }
        await this.safeUpdateReceiptState(
          binding,
          "failed",
          now,
          webhookOutcome.error,
        );
        return {
          dispatched: false,
          bindingId: binding.id,
          status: "failed",
          deliveryTarget: "reply_webhook",
          chunksSent: webhookOutcome.chunksSent,
          error: webhookOutcome.error,
        };
      }

      // 回落：通过 NotificationService 向对应 IM 平台渠道投递
      if (!this.notifications) {
        return {
          dispatched: false,
          bindingId: binding.id,
          status: "skipped",
          deliveryTarget: "none",
          chunksSent: 0,
          error: null,
        };
      }

      const channel = platformToAlertChannel(binding.platform);
      let chunksSent = 0;
      let anyBlockedOrFailed = false;
      let failureDetail: string | null = null;
      let anySent = false;

      for (const chunk of formatted.chunks) {
        const results = await this.notifications.sendToChannels(
          {
            title: formatted.title,
            content: chunk,
            level: formatted.level,
          },
          [channel],
        );
        const outcome = results[binding.platform];
        if (outcome === "sent") {
          chunksSent += 1;
          anySent = true;
        } else if (outcome === "blocked" || outcome === "failed") {
          anyBlockedOrFailed = true;
          failureDetail = `notification channel ${binding.platform} returned ${outcome}`;
          break;
        } else {
          // "skipped" 或渠道未配置：不标 failed，退出循环
          break;
        }
      }

      const now = new Date();
      if (anyBlockedOrFailed) {
        await this.safeUpdateReceiptState(
          binding,
          "failed",
          now,
          failureDetail,
        );
        return {
          dispatched: false,
          bindingId: binding.id,
          status: "failed",
          deliveryTarget: "notification_channel",
          chunksSent,
          error: failureDetail,
        };
      }

      if (anySent) {
        await this.safeUpdateReceiptState(binding, "sent", now, null);
        return {
          dispatched: true,
          bindingId: binding.id,
          status: "sent",
          deliveryTarget: "notification_channel",
          chunksSent,
          error: null,
        };
      }

      return {
        dispatched: false,
        bindingId: binding.id,
        status: "skipped",
        deliveryTarget: "none",
        chunksSent: 0,
        error: null,
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `[ChannelReceiptDispatcher] dispatchReceiptForSession failed (fail-open): ${sanitizeLogText(message)}`,
      );
      return {
        dispatched: false,
        status: "failed",
        deliveryTarget: "none",
        chunksSent: 0,
        error: truncateReceiptError(message),
      };
    }
  }

  /**
   * 消费 `DOMAIN_EVENTS.AGENT_SESSION_FINISHED` 终态事件并自动触发 IM 回执投递。
   *
   * 仅对存在 `channel_session_bindings` 绑定且尚未发送成功（`lastReceiptStatus !== 'sent'`）的会话执行；
   * 其余非 IM 会话零额外 DB 查询直接早退；所有补充查询均严格 fail-open。
   */
  async handleSessionFinishedEvent(
    payload: AgentSessionFinishedEventPayload,
  ): Promise<ChannelReceiptDispatchResult> {
    const sessionId =
      typeof payload?.sessionId === "string" ? payload.sessionId.trim() : "";
    if (!sessionId || !isUuidShape(sessionId)) {
      return {
        dispatched: false,
        status: "skipped",
        deliveryTarget: "none",
        chunksSent: 0,
        error: null,
      };
    }

    const binding = await this.bindingRepo.findOne({ where: { sessionId } });
    if (!binding || binding.lastReceiptStatus === "sent") {
      return {
        dispatched: false,
        bindingId: binding?.id,
        status: "skipped",
        deliveryTarget: "none",
        chunksSent: 0,
        error: null,
      };
    }

    const details = await this.loadSessionReceiptDetails(
      sessionId,
      payload.finishedAt,
    );
    return this.dispatchReceiptForSession(sessionId, {
      status: payload.state,
      summary: details.summary,
      durationMs: details.durationMs,
      deliverableNames: details.deliverableNames,
      consoleUrl: this.buildSessionConsoleUrl(sessionId),
    });
  }

  private buildSessionConsoleUrl(sessionId: string): string | null {
    const rawBase =
      this.config?.get<string>("APP_PUBLIC_URL") ??
      this.config?.get<string>("CONSOLE_BASE_URL") ??
      this.config?.get<string>("PUBLIC_BASE_URL");
    if (!rawBase || !rawBase.trim()) return null;
    const base = rawBase.trim().replace(/\/+$/, "");
    return safeConsoleUrl(`${base}/agent/sessions/${sessionId}`);
  }

  private async loadSessionReceiptDetails(
    sessionId: string,
    eventFinishedAt?: string,
  ): Promise<{
    summary: string | null;
    durationMs: number | null;
    deliverableNames: string[];
  }> {
    let summary: string | null = null;
    let durationMs: number | null = null;
    let deliverableNames: string[] = [];

    if (!this.dataSource) {
      return { summary, durationMs, deliverableNames };
    }

    try {
      const rows = (await this.dataSource.query(
        `SELECT "summary", "errorMessage", "startedAt", "finishedAt", "createdAt"
           FROM "agent_sessions"
          WHERE "id" = $1
          LIMIT 1`,
        [sessionId],
      )) as Array<{
        summary?: unknown;
        errorMessage?: unknown;
        startedAt?: Date | string | null;
        finishedAt?: Date | string | null;
        createdAt?: Date | string | null;
      }>;
      const row = rows?.[0];
      if (row) {
        const cleanSummary =
          typeof row.summary === "string" ? row.summary.trim() : "";
        const cleanError =
          typeof row.errorMessage === "string" ? row.errorMessage.trim() : "";
        summary = cleanSummary || cleanError || null;

        const startRaw = row.startedAt ?? row.createdAt;
        const endRaw = row.finishedAt ?? eventFinishedAt;
        const startMs =
          startRaw instanceof Date
            ? startRaw.getTime()
            : typeof startRaw === "string"
              ? Date.parse(startRaw)
              : NaN;
        const endMs =
          endRaw instanceof Date
            ? endRaw.getTime()
            : typeof endRaw === "string"
              ? Date.parse(endRaw)
              : NaN;
        if (Number.isFinite(startMs) && Number.isFinite(endMs)) {
          durationMs = Math.max(0, endMs - startMs);
        }
      }
    } catch {
      // 容错降级：仅按事件状态投递回执，不阻断主流程。
    }

    try {
      const rows = (await this.dataSource.query(
        `SELECT COALESCE(NULLIF(TRIM("display"), ''), "path") AS "name"
           FROM "agent_turn_deliverables"
          WHERE "sessionId" = $1
          ORDER BY "createdAt" ASC
          LIMIT $2`,
        [sessionId, MAX_DELIVERABLES_DISPLAY],
      )) as Array<{ name?: unknown }>;
      deliverableNames = (rows ?? [])
        .map((r) => (typeof r?.name === "string" ? r.name.trim() : ""))
        .filter((n) => n.length > 0);
    } catch {
      // 表未迁移或单测无该表时静默回落空数组。
    }

    return { summary, durationMs, deliverableNames };
  }
}
