import { client } from '../../api/client';
import type { ApprovalImCard, SendCardBody } from './types';

/**
 * W3-5 IM 审批交互卡片 · API 客户端。
 *
 * 后端来源：admin-api/src/modules/approval-im/approval-im.controller.ts
 * （`@Controller("approval-im")`，全局前缀 `/api`；卡片管理面 ADMIN-only）。
 */

/** GET /approval-im/cards 卡片投递记录列表。 */
export function listCards(): Promise<ApprovalImCard[]> {
  return client.get('/approval-im/cards');
}

/** POST /approval-im/cards 为指定审批单推送交互卡片。 */
export function sendCard(body: SendCardBody): Promise<ApprovalImCard> {
  return client.post('/approval-im/cards', body);
}
