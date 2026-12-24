/**
 * W6-6：提示词模板的**纯函数**层（变量提取 / 渲染 / LIKE 转义）。
 *
 * 渲染纪律（三条都对应真实失效场景）：
 *  1. **单 pass 替换**：一次遍历正则替换，替换值里的 `{{...}}` 不再展开——
 *     天然阻断 `{{a}} → {{b}} → …` 递归注入（变量值来自用户输入）；
 *  2. **不做任何表达式求值**：没有 eval / new Function / 模板引擎，`{{x.y}}`
 *     这类形态**不是**占位符，按原文保留；
 *  3. **缺失变量保留原文并上报**：渲染不静默吞掉，服务层据此 400 并列出
 *     `missing`（盘查得出「哪几个变量没填」），而不是渲染出一段读得通但缺内容
 *     的提示词。
 *
 * 转义：`\{{name}}`（反斜杠 + 占位）按**字面量** `{{name}}` 输出，既不计入
 * 变量提取、也不会因缺值报错。仅支持单层反斜杠转义（`\\{{name}}` 中第一个
 * 反斜杠原样保留，第二个起转义作用——不引入第二套语义）。
 */

/**
 * 占位符：可选转义符 + `{{ name }}`（两侧空白容忍，变量名最长 64）。
 *
 * ⚠️ 用**正则字面量**而不是 `new RegExp(...)`：后者需要把反斜杠写两遍，
 * 而花括号一旦漏转义（`{{{`）整条正则就静默失配（实测 0 命中、所有模板都
 * 提取不出变量）——字面量形式下这个问题只可能犯一次且一眼可见。
 */
const PLACEHOLDER_RE = /(\\?)\{\{\s*([A-Za-z_][A-Za-z0-9_]{0,63})\s*\}\}/g;

/** 渲染结果。 */
export interface PromptRenderResult {
  /** 渲染后的正文；缺失变量保留 `{{name}}` 原文。 */
  text: string;
  /** 缺失的变量名（去重、按出现顺序）；空数组 = 全部命中。 */
  missing: string[];
  /** 实际替换的变量名（去重、按首次出现顺序）。 */
  usedVariables: string[];
}

/**
 * 从模板正文提取变量名（去重，按首次出现顺序）。
 *
 * 转义占位（`\{{name}}`）**不计入**——它按字面量输出，不需要取值。
 */
export function extractPromptVariables(body: string): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  if (typeof body !== "string") return names;
  for (const match of body.matchAll(PLACEHOLDER_RE)) {
    const escaped = match[1] === "\\";
    const name = match[2];
    if (escaped || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}

/**
 * 渲染模板正文：`{{var}}` 用 `values` 替换，返回正文、缺失变量与实际替换的变量。
 *
 * 值语义：字符串直出；对象 JSON 序列化；其余 `String()`。键缺失 / 值为
 * `null`/`undefined` 一律视为**缺失**（保留原文并进 `missing`）——「显式空串」
 * 与「没填」必须是两种结果，否则调用方无从分辨。
 */
export function renderPromptBody(
  body: string,
  values: Record<string, unknown> = {},
): PromptRenderResult {
  const missing: string[] = [];
  const usedVariables: string[] = [];
  const seenMissing = new Set<string>();
  const seenUsed = new Set<string>();
  if (typeof body !== "string") return { text: "", missing, usedVariables };

  const text = body.replace(
    PLACEHOLDER_RE,
    (whole: string, escape: string, name: string) => {
      if (escape === "\\") return `{{${name}}}`;
      const has = Object.prototype.hasOwnProperty.call(values, name);
      const value = has ? values[name] : undefined;
      if (!has || value === null || value === undefined) {
        if (!seenMissing.has(name)) {
          seenMissing.add(name);
          missing.push(name);
        }
        return whole;
      }
      if (!seenUsed.has(name)) {
        seenUsed.add(name);
        usedVariables.push(name);
      }
      return typeof value === "object" ? JSON.stringify(value) : String(value);
    },
  );
  return { text, missing, usedVariables };
}

/**
 * LIKE / ILIKE 元字符转义（先反斜杠再 `%`/`_`，顺序不能反）。
 *
 * 与 kb-doc / audit 同口径：不转义时用户搜 `a_b` 会匹配 `aXb`，搜 `%` 会
 * 命中全表——结果集「看起来能用」，却悄悄多出无关行。
 */
export function escapeLikePattern(input: string): string {
  return input.replace(/\\/g, "\\\\").replace(/[%_]/g, "\\$&");
}
