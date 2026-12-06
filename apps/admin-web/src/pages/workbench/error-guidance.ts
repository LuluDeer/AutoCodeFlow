/**
 * 工作台错误 → 可执行指引的分类器（纯函数，便于单测）。
 *
 * 后端错误串是给排障用的（例如「AI 路由不可用/未配置（… tokens 为 0）」），
 * 直接铺在横幅里普通用户不知道下一步做什么。这里只做**展示层**归类：
 * 原始串仍保留为次要信息，不修改后端契约（inbox-failures 等用例断言它）。
 */

import { isModelRouteBlockedError } from '../../utils/model-route-error';

export type WorkbenchErrorKind = 'no_model_route' | 'generic';

export function classifyWorkbenchError(message: string | null | undefined): WorkbenchErrorKind {
  if (!message) return 'generic';
  return isModelRouteBlockedError(message) ? 'no_model_route' : 'generic';
}

/** 模型接入设置页的深链（系统 → 模型接入与分配）。 */
export const MODEL_SETTINGS_PATH = '/settings?tab=ai';
