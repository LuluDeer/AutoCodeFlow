import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import type { AgentStep } from "../entities/agent-step.entity";
import { AgentSession } from "../entities/agent-session.entity";
import { AgentSessionService } from "../runtime/agent-session.service";
import { assertAgentSessionAccess } from "../runtime/agent-session-ownership";
import {
  SESSION_TITLE_FALLBACK_LENGTH,
  SESSION_TITLE_MAX_LENGTH,
  type SessionTitleSource,
} from "./session-title.constants";
import { sessionTitleError } from "./session-title.errors";

/** Nest 注入令牌：会话标题模型调用器（没有真实模型时可注入替身）。 */
export const TITLE_MODEL_CALLER = Symbol("TITLE_MODEL_CALLER");

/** 传给标题模型调用器的一条首轮用户消息。 */
export interface TitleModelCallerRequest {
  sessionId: string;
  userText: string;
  messageSeqs: number[];
}

/** 可注入的标题模型调用器：返回模型生成的标题，失败或空表示需要降级。 */
export interface TitleModelCaller {
  generateTitle(request: TitleModelCallerRequest): Promise<string | null>;
}

/** 函数式调用器替身（单测/接入方也可以直接给一个函数）。 */
export type TitleModelCallerFn = (
  request: TitleModelCallerRequest,
) => Promise<string | null> | string | null;

export type TitleModelCallerLike = TitleModelCaller | TitleModelCallerFn;

export interface GenerateTitleOptions {
  caller?: TitleModelCallerLike | null;
}

/** 会话标题读视图（GET /agent/session-title/:sessionId 的响应）。 */
export interface SessionTitleView {
  title: string | null;
  titleSource: SessionTitleSource | null;
  titleGeneratedAt: Date | null;
}

interface FirstUserText {
  seq: number;
  text: string;
}

/** 取第一条有正文的 user 步骤（listSteps 已按 seq 升序）。 */
function pickFirstUserText(steps: AgentStep[]): FirstUserText | null {
  for (const step of steps) {
    if (step.role !== "user") continue;
    const text = typeof step.content === "string" ? step.content.trim() : "";
    if (text) return { seq: step.seq, text };
  }
  return null;
}

/** 降级标题：首条用户文本折叠空白后截前 30 个字。 */
export function buildFallbackTitle(userText: string): string {
  const oneLine = userText.replace(/\s+/g, " ").trim();
  return Array.from(oneLine).slice(0, SESSION_TITLE_FALLBACK_LENGTH).join("");
}

/** 模型返回的标题做空白折叠与列宽截断；空串/非字符串 => null（走降级）。 */
function normalizeGeneratedTitle(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const oneLine = raw.replace(/\s+/g, " ").trim();
  if (!oneLine) return null;
  return Array.from(oneLine).slice(0, SESSION_TITLE_MAX_LENGTH).join("");
}

/**
 * Wave 20（w20-session-title）：会话自动标题服务。
 *
 * 状态口径（agent_sessions 三列）：
 *  - `titleSource = 'user'`：用户手工改名，**钉住**——generate / regenerate 都不覆盖；
 *  - `titleSource = 'auto' | 'fallback'` 且 title 非空：已生成过，generateTitle 不重复生成；
 *  - 其余（NULL / 空标题）：走首条 user 文本 -> TitleModelCaller 生成，失败用前 30 字降级。
 *
 * 并发：所有自动写入都是条件 UPDATE（`titleSource IS NULL OR titleSource <> 'user'`），
 * 与并发的用户改名撞车时 0 行命中，不把用户 pin 覆盖掉。
 */
@Injectable()
export class AgentSessionTitleService {
  private readonly logger = new Logger(AgentSessionTitleService.name);

  constructor(
    @InjectRepository(AgentSession)
    private readonly sessions: Repository<AgentSession>,
    private readonly sessionService: AgentSessionService,
    @Optional()
    @Inject(TITLE_MODEL_CALLER)
    private readonly injectedCaller: TitleModelCallerLike | null = null,
  ) {}

  /** GET：读会话标题视图（带归属校验）。 */
  async getTitle(
    sessionId: string,
    viewer?: AuthUser | null,
  ): Promise<SessionTitleView> {
    const session = await this.sessionService.requireById(sessionId);
    assertAgentSessionAccess(viewer, session);
    return this.toView(session);
  }

  /**
   * 自动生成标题：用户 pin 直接返回当前；已有的 auto/fallback 非空标题不重复生成；
   * 否则取首条 user 文本调用 TitleModelCaller，成功 auto，失败/空 fallback。
   */
  async generateTitle(
    sessionId: string,
    options: GenerateTitleOptions = {},
  ): Promise<SessionTitleView> {
    const session = await this.sessionService.requireById(sessionId);
    if (session.titleSource === "user") return this.toView(session);
    if (this.hasUsableTitle(session)) return this.toView(session);
    return this.generateAndWrite(
      session,
      options.caller ?? this.injectedCaller,
    );
  }

  /** 重新生成：清掉 auto 的「已生成」短路，但用户 pin 永不覆盖。 */
  async regenerate(
    sessionId: string,
    viewer?: AuthUser | null,
    options: GenerateTitleOptions = {},
  ): Promise<SessionTitleView> {
    const session = await this.sessionService.requireById(sessionId);
    assertAgentSessionAccess(viewer, session);
    if (session.titleSource === "user") return this.toView(session);
    return this.generateAndWrite(
      session,
      options.caller ?? this.injectedCaller,
    );
  }

  /** 用户手工设置标题：titleSource 置 user 钉住，并清空自动生成时间。 */
  async setUserTitle(
    sessionId: string,
    title: string,
    viewer?: AuthUser | null,
  ): Promise<SessionTitleView> {
    const normalized = this.normalizeUserTitle(title);
    const session = await this.sessionService.requireById(sessionId);
    assertAgentSessionAccess(viewer, session);

    // adr-026-exempt: 用户手工改名是显式终态覆盖（titleSource 置 user 即钉住），
    // 不写其它状态列；与自动生成的竞态由生成侧的 titleSource 条件写兜底。
    const res = await this.sessions
      .createQueryBuilder()
      .update(AgentSession)
      .set({
        title: normalized,
        titleSource: "user",
        titleGeneratedAt: null,
        titleMessageSeqs: [],
      })
      .where("id = :sessionId", { sessionId })
      .execute();
    if ((res.affected ?? 0) === 0) {
      const latest = await this.sessionService.requireById(sessionId);
      return this.toView(latest);
    }
    return { title: normalized, titleSource: "user", titleGeneratedAt: null };
  }

  private hasUsableTitle(session: AgentSession): boolean {
    return (
      (session.titleSource === "auto" || session.titleSource === "fallback") &&
      typeof session.title === "string" &&
      session.title.trim().length > 0
    );
  }

  private normalizeUserTitle(title: string): string {
    if (typeof title !== "string") {
      throw sessionTitleError("SESSION_TITLE_EMPTY");
    }
    const normalized = title.trim();
    if (!normalized) throw sessionTitleError("SESSION_TITLE_EMPTY");
    if (Array.from(normalized).length > SESSION_TITLE_MAX_LENGTH) {
      throw sessionTitleError("SESSION_TITLE_TOO_LONG", {
        max: SESSION_TITLE_MAX_LENGTH,
      });
    }
    return normalized;
  }

  private async generateAndWrite(
    session: AgentSession,
    caller: TitleModelCallerLike | null,
  ): Promise<SessionTitleView> {
    const steps = await this.sessionService.listSteps(session.id);
    const first = pickFirstUserText(steps);
    if (!first) return this.toView(session);

    const messageSeqs = [first.seq];
    const generated = await this.callTitleModel(caller, {
      sessionId: session.id,
      userText: first.text,
      messageSeqs,
    });
    const now = new Date();
    const title = generated ?? buildFallbackTitle(first.text);
    const titleSource: SessionTitleSource = generated ? "auto" : "fallback";

    // 条件写口径：WHERE id = $1 AND (titleSource IS NULL OR titleSource <> 'user')
    // —— 并发的用户 PATCH 已把 titleSource 置 user 时命中 0 行，绝不覆盖用户 pin。
    const res = await this.sessions
      .createQueryBuilder()
      .update(AgentSession)
      .set({
        title,
        titleSource,
        titleGeneratedAt: now,
        titleMessageSeqs: messageSeqs,
      })
      .where("id = :sessionId", { sessionId: session.id })
      .andWhere(`("titleSource" IS NULL OR "titleSource" <> 'user')`)
      .execute();
    if ((res.affected ?? 0) > 0) {
      return { title, titleSource, titleGeneratedAt: now };
    }
    const latest = await this.sessionService.findById(session.id);
    return this.toView(latest ?? session);
  }

  private async callTitleModel(
    caller: TitleModelCallerLike | null,
    request: TitleModelCallerRequest,
  ): Promise<string | null> {
    if (!caller) return null;
    try {
      const raw =
        typeof caller === "function"
          ? await caller(request)
          : await caller.generateTitle(request);
      return normalizeGeneratedTitle(raw);
    } catch (err: unknown) {
      this.logger.warn(
        `session title model call failed: session=${request.sessionId} — ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return null;
    }
  }

  private toView(session: AgentSession): SessionTitleView {
    return {
      title: session.title ?? null,
      titleSource: (session.titleSource as SessionTitleSource | null) ?? null,
      titleGeneratedAt: session.titleGeneratedAt ?? null,
    };
  }
}
