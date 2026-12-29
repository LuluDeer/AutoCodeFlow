/**
 * R16：把「待我处理」裁决接到既有桌面审批桥（acfConsole.decideApproval）。
 * 只做参数映射与结果归一，不伪造成功：桥缺失 / 非 ok / 抛错一律返回 { ok: false, error }。
 */
import type { NeedsYouDecision, NeedsYouItem } from './needs-you-model';

export interface NeedsYouBridgeResult {
  ok: boolean;
  error?: string;
}

interface ApprovalBridge {
  decideApproval?: (input: {
    sessionId: string;
    key: string;
    decision: 'grant' | 'deny';
    reason?: string;
  }) => Promise<{ ok?: boolean; error?: string } | null | undefined>;
}

function approvalBridge(): ApprovalBridge | null {
  if (typeof window === 'undefined') return null;
  const host = (window as unknown as {
    electronAPI?: { acfConsole?: Record<string, unknown> };
  }).electronAPI;
  const candidate = host?.acfConsole?.decideApproval;
  return typeof candidate === 'function' ? (host?.acfConsole as unknown as ApprovalBridge) : null;
}

export async function decideNeedsYouViaBridge(
  item: NeedsYouItem,
  decision: NeedsYouDecision,
  reason?: string,
): Promise<NeedsYouBridgeResult> {
  const bridge = approvalBridge();
  if (!bridge || typeof bridge.decideApproval !== 'function') {
    return { ok: false, error: '审批桥不可用' };
  }
  const sessionId = typeof item.sessionId === 'string' ? item.sessionId.trim() : '';
  const key = typeof item.id === 'string' ? item.id.trim() : '';
  if (!sessionId || !key) return { ok: false, error: '审批参数不完整' };
  try {
    const result = await bridge.decideApproval({
      sessionId,
      key,
      decision: decision === 'allow_once' ? 'grant' : 'deny',
      ...(typeof reason === 'string' && reason.trim() !== '' ? { reason: reason.trim() } : {}),
    });
    if (result && result.ok === true) return { ok: true };
    return {
      ok: false,
      error: result && typeof result.error === 'string' && result.error ? result.error : '裁决失败',
    };
  } catch (err: unknown) {
    return { ok: false, error: err instanceof Error && err.message ? err.message : '裁决失败' };
  }
}
