/**
 * 审批单自带 preview 信封的解析（从 AgentSessionsPage 外提）。
 *
 * 纯函数 + 类型，不依赖 React；页面侧只消费「可展示参数 / 原文 / 是否截断」。
 */
import type { AgentApproval } from '../../api/agent';

/** 类型是本地扩展而不是改 `api/agent.ts`：新列是可选字段，旧后端/旧响应缺它们
 *  时页面必须照旧工作（灰度期前后端不同步）。 */
export type AgentApprovalWithExcerpt = AgentApproval & {
  argsDigest?: string | null;
  preview?: string | null;
};

export interface ApprovalExcerpt {
  /** 信封里 args 解析出的结构化参数；被截断切断 JSON 时为 null。 */
  args: Record<string, unknown> | null;
  /** 信封里 args 的**未转义**原文：解析不出对象时直接展示（让人看到截到哪）。 */
  argsText: string | null;
  /** 服务端因超 2KB 截断过——必须显式告诉审批人「你看的不是全部」。 */
  truncated: boolean;
}

/** 解析审批单自带的 preview 信封；无预览返回 null（不臆造）。 */
export function parseApprovalPreview(
  preview: string | null | undefined,
): ApprovalExcerpt | null {
  if (typeof preview !== 'string' || preview.length === 0) return null;
  try {
    const env = JSON.parse(preview) as { truncated?: unknown; args?: unknown };
    const argsText = typeof env.args === 'string' ? env.args : null;
    let args: Record<string, unknown> | null = null;
    if (argsText !== null) {
      try {
        const parsed = JSON.parse(argsText) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          args = parsed as Record<string, unknown>;
        }
      } catch {
        // 截断会把 args 切成半个 JSON：这不是错误，是「部分可见」
        args = null;
      }
    }
    return { args, argsText, truncated: env.truncated === true };
  } catch {
    // 信封本身不可解析（未来格式变更）：原样展示，绝不吞掉
    return { args: null, argsText: preview, truncated: false };
  }
}
