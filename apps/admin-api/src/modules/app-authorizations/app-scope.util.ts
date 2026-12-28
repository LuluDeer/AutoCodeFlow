import { createHash } from "node:crypto";
// 序列化口径复用仓内唯一事实源（SOP front-matter 的键递归排序）。本文件**不抄第二份**
// canonical 形态：两份规范化就等于同一组 scope 能算出两个指纹，"范围有没有变"立刻说不清。
import { stableStringify } from "../sop/sop-frontmatter";

/**
 * 对外可解释的 scope 词表（R38 / P0-2）。
 *
 * ## 为什么不能再借 `ApiKeyScope`（readonly/trigger/manage）
 *
 * 那三个词是**内部分级**：同意页上写「manage」等于什么都没说，用户只能全给或者不给，
 * 于是他会选择全给。这里每个词都是「这个应用能对我做的**一件具体事**」，中文标签直接
 * 给到界面，风险提示单独一条（`riskNotes`）。
 *
 * ## 词表是封闭的
 *
 * 出现未注册词 ⇒ 整请求拒（`OAUTH_SCOPE_DENIED`），不做「认识的收下、不认识的忽略」：
 * 后者会让浏览器端的授权请求与服务端的实际授权范围**静默不一致**，用户点的和拿到的不
 * 是同一件事。
 *
 * ## 空集不构成授权
 *
 * 与 `capability-scope.gate.ts`（空集恒拒）同一条纪律：零范围的同意行在审计上等于
 * 「用户授权了这个应用做任何事」的空白授权书。库层另有 `cardinality(scopes) > 0` 的 CHECK。
 */

/** 固定 6 个词 + 中文可解释标签（界面文案的唯一来源）。 */
export const APP_SCOPE_LABELS = {
  "task:read": "读我的任务",
  "task:trigger": "触发我的任务",
  "execution:read": "读我的执行日志",
  "capability:read": "读我可见的技能目录",
  "a2a:task:create": "以我的名义派活给数字员工",
  "a2a:task:read": "读我派的活",
} as const;

/** 词表类型：拼错一个词是**编译期**错误。 */
export type AppScope = keyof typeof APP_SCOPE_LABELS;

/** 词表全集（顺序 = 展示顺序，也是指纹的排序基准）。 */
export const APP_SCOPE_KEYS: readonly AppScope[] = Object.keys(
  APP_SCOPE_LABELS,
) as AppScope[];

/** 规范化失败的稳定原因（可进错误码参数与测试断言）。 */
export type ScopeRejection = "not_a_list" | "empty" | "unknown_scope";

export interface ScopeAccepted {
  ok: true;
  /** 去重 + 按词表顺序排序后的范围（写库与算指纹都用这一份）。 */
  scopes: AppScope[];
}

export interface ScopeRejected {
  ok: false;
  reason: ScopeRejection;
  /** `unknown_scope` 时给出具体未注册词（给调用方看，不是给攻击者看的枚举面）。 */
  unknown?: string[];
}

export type ScopeCheck = ScopeAccepted | ScopeRejected;

/**
 * 显式类型守卫（不是啰嗦写法）。
 *
 * 本仓 `strictNullChecks: false`（`check-strictness.mjs` 钉住），字面量判别属性不会
 * 自动收窄——`if (!checked.ok)` 之后 `checked.reason` 仍被判为不存在。自定义守卫
 * 可以无条件收窄，语义与判别联合一致（同 `app-client-redirect.util.ts` 的写法）。
 */
export function isScopeRejected(check: ScopeCheck): check is ScopeRejected {
  return check.ok === false;
}

/**
 * 规范化一份范围请求。
 *
 * 去重是**静默**的（`task:read task:read` 不算错误：重复词不扩大权限，也不该让第三方
 * 因为拼接失误拿不到码）；未注册词则整请求拒——两者的区别在于「是否改变了授权语义」。
 */
export function normalizeScopes(input: unknown): ScopeCheck {
  if (!Array.isArray(input)) return { ok: false, reason: "not_a_list" };
  const unknown: string[] = [];
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const raw of input) {
    if (typeof raw !== "string") {
      return { ok: false, reason: "not_a_list" };
    }
    const word = raw.trim();
    if (word.length === 0) continue;
    if (!Object.prototype.hasOwnProperty.call(APP_SCOPE_LABELS, word)) {
      if (!unknown.includes(word)) unknown.push(word);
      continue;
    }
    if (seen.has(word)) continue;
    seen.add(word);
    kept.push(word);
  }
  if (unknown.length > 0) {
    return { ok: false, reason: "unknown_scope", unknown };
  }
  if (kept.length === 0) return { ok: false, reason: "empty" };
  return { ok: true, scopes: canonicalScopeOrder(kept) };
}

/**
 * 词表顺序归一（不是字典序）。
 *
 * 用词表的固定顺序而不是 `sort()`：库里的 `scopes` 数组要能被「照原样显示」，展示顺序
 * 就该稳定且按风险从低到高，而不是随字母表跳。两种顺序都满足"顺序无关"，但只有这一种
 * 让读面不用二次排序。
 */
export function canonicalScopeOrder(words: readonly string[]): AppScope[] {
  const held = new Set(words);
  return APP_SCOPE_KEYS.filter((key) => held.has(key));
}

/**
 * 解析 OAuth 的 `scope` 参数（空格分隔；`+` 是表单编码里的空格残留，一并当分隔）。
 *
 * 返回数组而不是直接规范化：调用方要先判「有没有传」再判「是不是空集」，两个失败
 * 原因的文案不同（`missing` vs `empty`），合并成一条会让前端无法给出正确提示。
 */
export function parseScopeParameter(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  return raw
    .split(/[\s+]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/**
 * 范围指纹 = `sha256(stableStringify({ scopes }))`（64 位小写 hex）。
 *
 * 键序无关（只有一个键），**数组顺序无关**（先经 `canonicalScopeOrder`）——于是
 * `[a,b]` 与 `[b,a]` 同一指纹，而改任一词必然换指纹。这正是「再次同意时范围有没有变」
 * 的判据：变了就清空旧令牌，不让「缩小了范围但旧令牌仍带大范围」活下来。
 */
export function scopeFingerprint(scopes: readonly string[]): string {
  const payload = { scopes: canonicalScopeOrder(scopes) };
  return createHash("sha256").update(stableStringify(payload)).digest("hex");
}

/** 读面形状：`[{ key, label }]`——前端只负责渲染，不自己维护词表。 */
export interface ScopeDescriptor {
  key: AppScope;
  label: string;
}

/** 把范围词翻成可显示条目（顺序同词表）。 */
export function describeScopes(scopes: readonly string[]): ScopeDescriptor[] {
  return canonicalScopeOrder(scopes).map((key) => ({
    key,
    label: APP_SCOPE_LABELS[key],
  }));
}

/**
 * 风险提示（同意页必须显示「最坏情况」）。
 *
 * 只对**有对外副作用**的词出提示：读类最多是泄露，写类（触发任务、派活给数字员工）
 * 会真的让事情发生。文案写"能做什么"而不是"权限敏感"，因为用户看得懂前者。
 */
export function riskNotes(scopes: readonly string[]): string[] {
  const held = new Set(canonicalScopeOrder(scopes));
  const notes: string[] = [];
  if (held.has("execution:read")) {
    notes.push("能读到你的执行日志，可能包含任务变量与实际输出内容");
  }
  if (held.has("task:read")) {
    notes.push("能读到你的任务配置（含任务名、参数与调度设置）");
  }
  if (held.has("capability:read")) {
    notes.push("能读到你可见的技能目录（只读，不会安装或执行）");
  }
  if (held.has("task:trigger")) {
    notes.push("能触发你的任务，等同于以你的身份让任务真的跑起来");
  }
  if (held.has("a2a:task:create")) {
    notes.push("能以你的名义给数字员工派活，产生的工作量按你的身份计量");
  }
  if (held.has("a2a:task:read")) {
    notes.push("能读到你派给数字员工的活的进度与结果");
  }
  return notes;
}
