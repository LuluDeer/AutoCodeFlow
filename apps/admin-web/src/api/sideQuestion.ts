/**
 * Ephemeral `/btw` 会话只读旁路追问 API 客户端。
 *
 * 后端路由契约（`client` 的 baseURL 已含 `/api`，响应拦截器已拆信封）：
 * - `POST /api/agent/sessions/:sessionId/side-question`
 *   请求体：`{ question, maxContextSteps?, modelRef? }`
 *   响应体：`{ sessionId, question, answer, contextStepCount, modelUsed, fallbackUsed, latencyMs, ephemeral: true, answeredAt }`
 *
 * 类型策略：遵循 `check-web-type-drift` 守卫，所有契约类型定义在
 * `SideQuestionBtwPopover.tsx` 内，本文件仅做 `export type` 重导出。
 */
import { client } from './client';
import {
  SIDE_QUESTION_MAX_CONTEXT_STEPS,
  SIDE_QUESTION_MAX_LENGTH,
  SIDE_QUESTION_MIN_CONTEXT_STEPS,
  SIDE_QUESTION_MODEL_REF_MAX_LENGTH,
  type SideQuestionPayload,
  type SideQuestionResponse,
} from '../components/workbench/SideQuestionBtwPopover';

export type { SideQuestionPayload, SideQuestionResponse };

function normalizeSideQuestionResponse(
  raw: unknown,
  fallbackSessionId: string,
  fallbackQuestion: string,
): SideQuestionResponse {
  const rec = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const str = (v: unknown, fb = ''): string => (typeof v === 'string' ? v : fb);
  const num = (v: unknown, fb = 0): number =>
    typeof v === 'number' && Number.isFinite(v) ? v : fb;

  return {
    sessionId: str(rec.sessionId, fallbackSessionId),
    question: str(rec.question, fallbackQuestion),
    answer: str(rec.answer),
    contextStepCount: Math.max(0, Math.trunc(num(rec.contextStepCount, 0))),
    modelUsed: typeof rec.modelUsed === 'string' && rec.modelUsed.trim() ? rec.modelUsed : null,
    fallbackUsed: Boolean(rec.fallbackUsed),
    latencyMs: Math.max(0, num(rec.latencyMs, 0)),
    ephemeral: true,
    answeredAt: str(rec.answeredAt, new Date().toISOString()),
  };
}

/**
 * 发起临时只读旁路提问（`POST /api/agent/sessions/:sessionId/side-question`）。
 * 使用 `skipGlobalToast: true`，由弹层内联错误区呈现，避免打断主工作台视图。
 */
export async function askSessionSideQuestion(
  sessionId: string,
  payload: SideQuestionPayload,
  signal?: AbortSignal,
): Promise<SideQuestionResponse> {
  const trimmedSessionId = sessionId.trim();
  const trimmedQuestion = payload.question.trim().slice(0, SIDE_QUESTION_MAX_LENGTH);
  const body: SideQuestionPayload = {
    question: trimmedQuestion,
  };

  if (
    typeof payload.maxContextSteps === 'number' &&
    Number.isFinite(payload.maxContextSteps)
  ) {
    body.maxContextSteps = Math.min(
      SIDE_QUESTION_MAX_CONTEXT_STEPS,
      Math.max(SIDE_QUESTION_MIN_CONTEXT_STEPS, Math.trunc(payload.maxContextSteps)),
    );
  }

  const trimmedModelRef = typeof payload.modelRef === 'string' ? payload.modelRef.trim() : '';
  if (trimmedModelRef) {
    body.modelRef = trimmedModelRef.slice(0, SIDE_QUESTION_MODEL_REF_MAX_LENGTH);
  }

  const raw = await client.post<unknown>(
    `/agent/sessions/${encodeURIComponent(trimmedSessionId)}/side-question`,
    body,
    {
      ...(signal ? { signal } : {}),
      skipGlobalToast: true,
    },
  );
  return normalizeSideQuestionResponse(raw, trimmedSessionId, trimmedQuestion);
}
