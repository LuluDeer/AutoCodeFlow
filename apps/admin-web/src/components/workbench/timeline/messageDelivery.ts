/**
 * R16 — 消息发送状态状态机（纯逻辑）。
 *
 * 四态：sending（发送中，虚线环）→ awaiting（已发出待接收，三点）→ delivered（已送达，无标记）
 *      / failed（失败，单行原因 + 原地重发）。
 * 仅由既有时间线事实派生（isRunning / live / errorMessage / 是否有回复），不新增后端协议。
 */
export type MessageDeliveryPhase = 'sending' | 'awaiting' | 'delivered' | 'failed';

export interface MessageDeliveryState {
  phase: MessageDeliveryPhase;
  reason?: string;
}

export type MessageDeliveryEvent =
  | { type: 'send' }
  | { type: 'accepted' }
  | { type: 'delivered' }
  | { type: 'fail'; reason?: string }
  | { type: 'retry' }
  | { type: 'reset' };

/** 纯 reducer：send/retry → sending；accepted → awaiting；delivered；fail → failed(reason)；reset → null。 */
export function reduceMessageDelivery(
  state: MessageDeliveryState | null,
  event: MessageDeliveryEvent,
): MessageDeliveryState | null {
  switch (event.type) {
    case 'send':
    case 'retry':
      return { phase: 'sending' };
    case 'accepted':
      return { phase: 'awaiting' };
    case 'delivered':
      return { phase: 'delivered' };
    case 'fail': {
      const reason = event.reason ? singleLine(event.reason) : '';
      return reason ? { phase: 'failed', reason } : { phase: 'failed' };
    }
    case 'reset':
      return null;
    default:
      return state;
  }
}

export interface TimelineDeliveryInput {
  hasUser: boolean;
  isRunning: boolean;
  live: boolean;
  hasReplyAfterLastUser: boolean;
  errorMessage?: string | null;
}

function singleLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * 既有时间线事实 → 最后一条用户消息的发送状态：
 * · 有错误且尚无回复 → failed（单行原因）；
 * · 已有回复 → delivered（组件不渲染标记）；
 * · 运行中且实时流已连 → sending（虚线环）；运行中但未连 → awaiting（三点）；
 * · 其它 → null。
 */
export function deriveTimelineDeliveryState(input: TimelineDeliveryInput): MessageDeliveryState | null {
  if (!input.hasUser) return null;
  if (input.errorMessage && !input.hasReplyAfterLastUser) {
    const reason = singleLine(input.errorMessage);
    return reason ? { phase: 'failed', reason } : { phase: 'failed' };
  }
  if (input.hasReplyAfterLastUser) return { phase: 'delivered' };
  if (input.isRunning) return { phase: input.live ? 'sending' : 'awaiting' };
  return null;
}
