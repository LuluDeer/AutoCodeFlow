/** 模型路由缺失的统一判定（错误串来自后端，仅做展示层归类）。 */

const MODEL_ROUTE_BLOCKED = /AI\s*路由不可用|模型未实际调用|no\s*(?:active\s*)?model\s*route|no\s*(?:active\s*)?provider/i;

export function isModelRouteBlockedError(message: string | null | undefined): boolean {
  if (!message) return false;
  return MODEL_ROUTE_BLOCKED.test(message);
}
