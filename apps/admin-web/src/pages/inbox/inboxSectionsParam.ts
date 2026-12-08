/**
 * 收件箱 `?sections=a,b,c` 深链的解析（Dashboard「卡住与积压」入口使用）。
 *
 * 放在 `pages/inbox/` 而不是 `api/inbox.ts`：这是页面 URL 口径，不是数据契约；
 * 也避免把已经贴近体量上限的 api 模块继续推大（`check-size-caps` 是硬闸）。
 *
 * - 只接受 `INBOX_SECTIONS` 里的键，未知键忽略（前端参数不是后端查询，不必 400）；
 * - 去空白、去重；
 * - 解析后一个已知键都不剩（空串 / 全拼错）⇒ `null` ＝ 不启用小节过滤，
 *   回落全量视图。**不能**返回空集合——那会让页面看起来「整页没有待办」，
 *   把「链接写错」伪装成「事实为零」。
 */
import { INBOX_SECTIONS, type InboxSectionKey } from '../../api/inbox';

export function parseInboxSectionsParam(
  raw: string | null | undefined,
): ReadonlySet<InboxSectionKey> | null {
  if (!raw) return null;
  const known = new Set<string>(INBOX_SECTIONS);
  const picked = raw
    .split(',')
    .map((key) => key.trim())
    .filter((key): key is InboxSectionKey => known.has(key));
  return picked.length > 0 ? new Set(picked) : null;
}
