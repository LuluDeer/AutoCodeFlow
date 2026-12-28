/**
 * W3-5 IM 审批交互卡片 · 前端本地类型契约。
 *
 * 后端 DTO 位于 admin-api/src/modules/approval-im/dto/approval-im.dto.ts；
 * 本切片不跑 OpenAPI 类型生成，页面侧维护本地镜像，字段名与后端逐字对齐。
 */

/** 审批来源白名单（对齐后端 APPROVAL_SOURCES，与审批中心一致）。 */
export type ApprovalSource = 'agent_approval' | 'employee_grant_request';

/** 卡片投递渠道（对齐后端 CARD_CHANNELS）。 */
export type CardChannel = 'dingtalk' | 'feishu' | 'webhook';

/** 卡片状态机（对齐后端 approval_im_cards.status）。 */
export type CardStatus = 'pending' | 'approved' | 'denied' | 'failed' | 'expired';

/** IM 审批卡片投递记录。 */
export interface ApprovalImCard {
  id: string;
  source: ApprovalSource;
  approvalId: string;
  channel: CardChannel;
  recipient: string | null;
  title: string;
  summary: string | null;
  status: CardStatus;
  decisionReason: string | null;
  delivery: Record<string, string>;
  expiresAt: string | null;
  createdAt: string;
}

/** POST /approval-im/cards 请求体。 */
export interface SendCardBody {
  source: ApprovalSource;
  id: string;
  channel?: CardChannel;
  recipient?: string;
}
