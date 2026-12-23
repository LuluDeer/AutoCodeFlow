/**
 * R31：plan step 的真实计划正文组装（纯函数，零依赖，无 IO）。
 *
 * 输入是 plan handler 从 LLM 解析出的真实 JSON 字段：
 * - 优先用 LLM 自己输出的 `plan` 字段（Markdown 计划）；
 * - 缺省时用真实的 parsed.files 路径清单 + entry + notes 组织，不编造内容。
 * 正文有界（≤ 20_000 字符），超长显式标记截断，不静默丢正文。
 */

export const PLAN_BODY_TEXT_MAX = 20_000;
export const PLAN_BODY_TRUNCATED = '\n…（计划正文已截断）';

/** plan 回合 user prompt 里请求 JSON `plan` 字段的说明。 */
export const PLAN_FIELD_HINT =
  '请在 JSON 中附带 "plan" 字段：分步实施计划（Markdown 任务列表，每行 "1. ..."；批准后将作为计划正文注入下一轮）。';

export interface PlanEntrySpec {
  interpreter: string;
  path: string;
}

function filePathsOf(files: unknown): string[] {
  if (!Array.isArray(files)) return [];
  const out: string[] = [];
  for (const item of files.slice(0, 20)) {
    if (!item || typeof item !== 'object') continue;
    const filePath = (item as Record<string, unknown>).path;
    if (typeof filePath === 'string' && filePath.trim() !== '') out.push(filePath.trim());
  }
  return out;
}

/**
 * 由 LLM parsed JSON 的真实字段组装有界计划正文；无内容返回 ''。
 * notes 由调用方传入已截断的 notes（与 candidate 上展示的是同一份）。
 */
export function buildPlanBody(
  parsed: Record<string, unknown> | null | undefined,
  entry: PlanEntrySpec,
  notes = '',
): string {
  if (!parsed) return '';
  const planSource = typeof parsed.plan === 'string' ? parsed.plan.trim() : '';
  let raw = planSource;
  if (raw === '') {
    const lines: string[] = [];
    for (const filePath of filePathsOf(parsed.files)) {
      lines.push(`${lines.length + 1}. 写入文件 ${filePath}`);
    }
    lines.push(`${lines.length + 1}. 入口：${entry.interpreter} ${entry.path}`);
    const noteText = typeof notes === 'string' ? notes.trim() : '';
    if (noteText) lines.push(`${lines.length + 1}. 说明：${noteText}`);
    raw = lines.join('\n').trim();
  }
  if (raw === '') return '';
  if (raw.length <= PLAN_BODY_TEXT_MAX) return raw;
  return `${raw.slice(0, PLAN_BODY_TEXT_MAX - PLAN_BODY_TRUNCATED.length)}${PLAN_BODY_TRUNCATED}`;
}

/** 组装 candidate 尾部追加的「## 实施计划」小节；无正文返回 ''。 */
export function planBodySection(
  parsed: Record<string, unknown> | null | undefined,
  entry: PlanEntrySpec,
  notes = '',
): string {
  const text = buildPlanBody(parsed, entry, notes);
  return text ? `\n\n## 实施计划\n${text}` : '';
}
