/**
 * W6-6：提示词模板变量提取（前端预览用）。
 *
 * 与后端 modules/prompt-library/prompt-template.util.ts **同语义**：变量名以
 * 字母或下划线开头、后接字母 / 数字 / 下划线（最长 64）；转义占位 `\{{name}}`
 * 按字面量输出，不计入变量名。这里只用于编辑抽屉的即时提示与渲染表单生成，
 * 权威值永远以服务端返回的 `variables` 为准（前端提取结果可能与后端版本
 * 存在字面量差异，不据此判定合法性）。
 */

const PLACEHOLDER_RE =
  /(\\?)\{\{\s*([A-Za-z_][A-Za-z0-9_]{0,63})\s*\}\}/g;

/** 从正文提取变量名（去重、按首次出现顺序；转义占位不计入）。 */
export function extractPromptVariables(body: string): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  if (typeof body !== 'string') return names;
  for (const match of body.matchAll(PLACEHOLDER_RE)) {
    const escaped = match[1] === '\\';
    const name = match[2];
    if (escaped || seen.has(name)) continue;
    seen.add(name);
    names.push(name);
  }
  return names;
}
