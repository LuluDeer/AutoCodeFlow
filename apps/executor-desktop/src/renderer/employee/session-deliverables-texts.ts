/**
 * Wave 32（C16）每轮交付物徽标的局部双语文案（与 `artifact-texts.ts` 同款：
 * 不进共享 `texts.ts`，zh/en 成对，键集由 `SessionDeliverablesTextKey` 收口；
 * selftest 核对键位一致）。
 *
 * 三组必须**看起来不一样**的文案（本切片最容易犯的错就是把它们写成同一句）：
 *   · 空态（`empty`）：没有**记录**，不等于没有**产出**；
 *   · 截断（`truncated`）：只显示了最近几轮，更早的还在，只是没列出；
 *   · 未知（`unwired` / `badShape` / `error`）：我们**不知道**，而不是「0 个」。
 *
 * 徽标（`badge` / `badgeNoLines`）同理：拿不到增删行数时只说文件数，
 * **不写 +0/-0**。
 */
import { resolveRendererLocale } from "../i18n";

type TextEntry = string | ((...args: (string | number | boolean)[]) => string);

const ZH = {
  'employee.deliverables.title': '本轮交付物',
  'employee.deliverables.badge': (n: string | number | boolean, added: string | number | boolean, deleted: string | number | boolean) =>
    `本轮产出 ${n} 个文件（+${added}/-${deleted}）`,
  'employee.deliverables.badgeNoLines': (n: string | number | boolean) =>
    `本轮产出 ${n} 个文件（未记录增删行数）`,
  'employee.deliverables.turns': (n: string | number | boolean) => `共 ${n} 轮有交付记录`,
  'employee.deliverables.turnLabel': (n: string | number | boolean) => `第 ${n} 轮`,
  'employee.deliverables.loading': '正在读取本轮交付物…',
  'employee.deliverables.empty': '本会话还没有交付物记录；没有记录不等于没有产出。',
  'employee.deliverables.truncated': (n: string | number | boolean) =>
    `仅列出最近 ${n} 轮，更早的轮次没有出现在这里。`,
  'employee.deliverables.unwired': '本轮交付物摘要暂不可用：当前客户端还没有接线这一读面。',
  'employee.deliverables.badShape': '中台返回的交付物摘要形状异常，已停止渲染以免误导。',
  'employee.deliverables.error': '交付物摘要读取失败，可能是网络或登录态问题，可稍后重试。',
  'employee.deliverables.detailPending': '明细待打开会话详情',
  'employee.deliverables.openHint': '展开查看逐轮摘要',
} satisfies Record<string, TextEntry>;

const EN: Record<keyof typeof ZH, TextEntry> = {
  'employee.deliverables.title': 'Deliverables by turn',
  'employee.deliverables.badge': (n: string | number | boolean, added: string | number | boolean, deleted: string | number | boolean) =>
    `This turn delivered ${n} file(s) (+${added}/-${deleted})`,
  'employee.deliverables.badgeNoLines': (n: string | number | boolean) =>
    `This turn delivered ${n} file(s) — line counts not recorded`,
  'employee.deliverables.turns': (n: string | number | boolean) => `${n} turn(s) with delivery records`,
  'employee.deliverables.turnLabel': (n: string | number | boolean) => `Turn ${n}`,
  'employee.deliverables.loading': 'Reading deliverables for this session…',
  'employee.deliverables.empty': 'No delivery records for this session yet — no record does not mean no output.',
  'employee.deliverables.truncated': (n: string | number | boolean) =>
    `Only the latest ${n} turn(s) are listed; earlier turns are not shown here.`,
  'employee.deliverables.unwired': 'Deliverable summary unavailable: this client has not wired the read surface yet.',
  'employee.deliverables.badShape': 'The console returned an unexpected deliverable shape; rendering stopped to avoid misleading you.',
  'employee.deliverables.error': 'Could not read the deliverable summary. Check the network or sign-in state and retry later.',
  'employee.deliverables.detailPending': 'Details open in the session detail view',
  'employee.deliverables.openHint': 'Expand to see the per-turn summary',
};

export type SessionDeliverablesTextKey = keyof typeof ZH;

export const SESSION_DELIVERABLES_TEXTS = { zh: ZH, en: EN } as const;

/** 与 `tEmployee` 同口径：无 navigator 时按 zh，缺键回退键名。 */
export function tSessionDeliverables(
  key: SessionDeliverablesTextKey,
  ...args: (string | number | boolean)[]
): string {
  let locale: 'zh' | 'en' = 'zh';
  try {
    locale = resolveRendererLocale(() => navigator.language);
  } catch {
    locale = 'zh';
  }
  const entry = SESSION_DELIVERABLES_TEXTS[locale][key] as TextEntry;
  if (typeof entry === 'function') return entry(...args);
  return entry ?? key;
}
