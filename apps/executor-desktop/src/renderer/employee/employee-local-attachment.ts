/**
 * C5 切片 A：把「本机文本摘录」拼进员工消息草稿的纯函数。
 *
 * 设计边界（都不做）：
 *  - 不上传、不落盘、不写 localStorage：摘录只存在于草稿字符串里；
 *  - 不调用 /answer、不触发发送：拼进草稿后由用户自己按回车；
 *  - 不改草稿其它内容：只在**末尾**追加一个显式引用块。
 *
 * 引用块形状（用户一眼能看出这是附件而非自己的话）：
 *
 *   <空行><空行>【附件：<name> · 前 <N> 字符（· 已截断）】
 *   <正文>
 *   【附件结束】
 *
 * 预算：整份草稿 ≤ EMPLOYEE_ATTACHMENT_DRAFT_MAX（与 AgentMessageDto 的
 * content 上限 4000 同口径）。剩余空间不足 EMPLOYEE_ATTACHMENT_MIN_CHARS 时
 * **拒绝并给 reason**，绝不悄悄截掉用户已写的内容。
 */
/** 草稿总长上限（= 中台 AgentMessageDto.content 的 @MaxLength(4000)）。 */
export const EMPLOYEE_ATTACHMENT_DRAFT_MAX = 4_000;

/** 摘录正文的字符上限（与主进程 EMPLOYEE_EXCERPT_MAX_CHARS 同口径）。 */
export const EMPLOYEE_ATTACHMENT_TEXT_MAX = 2_000;

/** 文件名展示上限（单行化之后再截断）。 */
export const EMPLOYEE_ATTACHMENT_NAME_MAX = 120;

/** 剩余空间少于这个数就不值得附（连一行提示都放不下）。 */
export const EMPLOYEE_ATTACHMENT_MIN_CHARS = 40;

/** 引用块结尾标记。 */
export const EMPLOYEE_ATTACHMENT_FOOTER = '\n【附件结束】';

/** 拒绝原因（文案在 employee-local-attachment-texts.ts）。 */
export type AttachmentRejectReason = 'invalid' | 'no-text' | 'no-space';

/** 主进程返回的摘录载荷（渲染层只认这三个字段）。 */
export interface EmployeeExcerptPayload {
  name: string;
  text: string;
  truncated?: boolean;
}

export interface AppendExcerptResult {
  /** 追加后的草稿；未插入时原样返回入参草稿。 */
  draft: string;
  inserted: boolean;
  reason?: AttachmentRejectReason;
  /** 实际插入的字符数（按码点）。 */
  chars?: number;
  /** 插入后是否标注了「已截断」。 */
  truncated?: boolean;
}

/** 归一后的摘录结果（`invalid` = 响应形状不认识）。 */
export type AttachmentOutcome =
  | { status: 'attached'; name: string; text: string; truncated: boolean }
  | { status: 'denied' | 'cancelled' | 'unsupported' | 'unavailable' | 'failed'; error?: string }
  | { status: 'invalid' };

/** 控制字符 + 行/段分隔符 + 双向控制符：一律折成空格，避免伪造行或改写顺序。 */
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu;

/** 按码点数长度（不切代理对）。 */
export function countCodePoints(value: string): number {
  return typeof value === 'string' ? Array.from(value).length : 0;
}

/** 文件名单行化：控制字符折空格、空白收缩、限长。空 → 空串。 */
export function attachmentFileName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const single = raw.replace(CONTROL_CHARS, ' ').replace(/\s+/gu, ' ').trim();
  if (!single) return '';
  return Array.from(single).slice(0, EMPLOYEE_ATTACHMENT_NAME_MAX).join('');
}

/** 引用块头部（字符数 + 截断标记都写在头部，正文里不再加注解）。 */
export function attachmentHeader(name: string, chars: number, truncated: boolean): string {
  return `\n\n【附件：${name} · 前 ${chars} 字符${truncated ? ' · 已截断' : ''}】\n`;
}

/**
 * 追加摘录到草稿末尾。
 *
 * @param draft 现有草稿（非字符串按空串处理；不做 trim，避免改动用户内容）
 * @param excerpt 主进程返回的 {name,text,truncated}
 * @param max 草稿总长上限（默认 4000）
 */
export function appendExcerptToDraft(
  draft: unknown,
  excerpt: unknown,
  max: number = EMPLOYEE_ATTACHMENT_DRAFT_MAX,
): AppendExcerptResult {
  const base = typeof draft === 'string' ? draft : '';
  const limit = Number.isFinite(max) && max > 0 ? Math.floor(max) : EMPLOYEE_ATTACHMENT_DRAFT_MAX;
  if (!excerpt || typeof excerpt !== 'object') return { draft: base, inserted: false, reason: 'invalid' };
  const payload = excerpt as { name?: unknown; text?: unknown; truncated?: unknown };
  const name = attachmentFileName(payload.name);
  const rawText = typeof payload.text === 'string' ? payload.text : '';
  if (!name) return { draft: base, inserted: false, reason: 'invalid' };
  if (!rawText.trim()) return { draft: base, inserted: false, reason: 'no-text' };

  const points = Array.from(rawText);
  // 头部长度的上界：字符数按 TEXT_MAX 的位数算，并**总是**预留「已截断」后缀，
  // 这样后面真正截断时不需要回头改预算。
  const worstHeader = attachmentHeader(name, EMPLOYEE_ATTACHMENT_TEXT_MAX, true).length;
  const budget = limit - base.length - worstHeader - EMPLOYEE_ATTACHMENT_FOOTER.length;
  if (budget < EMPLOYEE_ATTACHMENT_MIN_CHARS) {
    return { draft: base, inserted: false, reason: 'no-space' };
  }
  // 预算按 **UTF-16 长度**扣（中台 @MaxLength 数的就是 string.length），
  // 但切片按**码点**推进：宁可少一个字符，也不把代理对劈成半个。
  const kept: string[] = [];
  let used = 0;
  for (const point of points) {
    if (kept.length >= EMPLOYEE_ATTACHMENT_TEXT_MAX) break;
    if (used + point.length > budget) break;
    kept.push(point);
    used += point.length;
  }
  const truncated = payload.truncated === true || kept.length < points.length; // mutation-residue-ok: 摘录截断字段/夹具的显式字面量，由长度比较推导，非钉死常量
  const next = base + attachmentHeader(name, kept.length, truncated) + kept.join('') + EMPLOYEE_ATTACHMENT_FOOTER;
  if (next.length > limit) return { draft: base, inserted: false, reason: 'no-space' };
  return { draft: next, inserted: true, chars: kept.length, truncated };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 静态错误原因清洗（去控制字符、限长；绝不把整段响应回显到 UI）。 */
function cleanReason(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const single = raw.replace(CONTROL_CHARS, ' ').replace(/\s+/gu, ' ').trim();
  return single ? single.slice(0, 120) : undefined;
}

/**
 * 桥响应归一。只认 6 个状态：
 *  - `excerpt` 必须带非空 name 与非空 text（否则 invalid，绝不用空串冒充摘录）；
 *  - 5 个拒绝状态原样透传；
 *  - `{ok:false,error}` → failed + 已清洗原因；其它形状 → invalid。
 */
export function normalizeExcerptResponse(value: unknown): AttachmentOutcome {
  if (!isRecord(value)) return { status: 'invalid' };
  if (value.ok === false) {
    const error = cleanReason(value.error);
    return error ? { status: 'failed', error } : { status: 'failed' };
  }
  if (value.ok !== true) return { status: 'invalid' };
  const data = value.data;
  if (!isRecord(data)) return { status: 'invalid' };
  const status = data.status;
  if (status === 'excerpt') {
    const name = attachmentFileName(data.name);
    const text = typeof data.text === 'string' ? data.text : '';
    if (!name || !text.trim()) return { status: 'invalid' };
    return {
      status: 'attached',
      name,
      text: Array.from(text).slice(0, EMPLOYEE_ATTACHMENT_TEXT_MAX).join(''),
      truncated: data.truncated === true,
    };
  }
  if (
    typeof status === 'string'
    && ['denied', 'cancelled', 'unsupported', 'unavailable', 'failed'].includes(status)
  ) {
    return { status: status as 'denied' | 'cancelled' | 'unsupported' | 'unavailable' | 'failed' };
  }
  return { status: 'invalid' };
}
