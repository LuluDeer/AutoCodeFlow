/**
 * prepare 阶段失败归因的**结构化打标**（写入侧）。
 *
 * R9 · task-37：`withExplicitFailureReason` 从 `routes/execute.ts` **逐字搬迁**
 * 而来（函数体一字未改），起因是切片 2（代码来源获取 → `execute-code-source.ts`）
 * 需要给自抛错误打 `package_fetch_failed` 标签，而它不能 import `execute.ts`：
 *
 *   · 反向 import 会成环（`execute.ts` 正向 import code-source）。虽然两处引用都
 *     发生在函数体内、初始化期不解引用，能跑，但那正是 R8 切片 1 明确拒绝的形态
 *     （`execute-interpreter.ts` 头注：靠回调注入而非反向依赖）。
 *   · 在 code-source 里再抄一份 `Object.defineProperty` 打标逻辑 ⇒ 同一个字段名
 *     `executorFailureReason` 出现两份实现，改一处忘另一处就是新的漂移面。
 *
 * ## 为什么只搬「写」不搬「读」
 *
 * 读取侧（`asCallbackFailureReason` / `readExplicitFailureReason`）**留在
 * `execute.ts`**。不是随意取舍：`scripts/check-failure-classifiers.mjs` 的
 * wrapper 接线判据（`node null/非白名单码让位`）按源码文本断言
 * `if (typeof code !== 'string') return null;` 与
 * `CallbackPayloadSchema.shape.failureReason.safeParse(code)` 出现在
 * `execute.ts` 里——那是「执行器阶段返回 null 表示我不知道，绝不压成 unknown」
 * 这条让位语义的守卫。把读取侧搬走会让它红，而那条守卫守的正是本模块不该碰的
 * 契约。写入侧没有这样的文本守卫（它只是个打标动作），因此可以干净地共享。
 *
 * ## 边界
 *
 *   · 纯函数，**零模块级状态**、零 IO、不读 config/logger。
 *   · 不 import `execute.ts`，也不 import 生成物分类器——本模块只负责「把已知的
 *     结构化码挂到错误对象上」；文本兜底仍是 `execute.ts::prepareFailureReason`。
 */
import type { CallbackFailureReason } from '../callback';

/** 给已知产品错误打上稳定的结构化归因；不改文案，也不碰生成物规则。 */
export function withExplicitFailureReason<E extends Error>(
  error: E,
  reason: CallbackFailureReason,
): E & { readonly executorFailureReason: CallbackFailureReason } {
  Object.defineProperty(error, 'executorFailureReason', {
    value: reason,
    enumerable: false,
    configurable: true,
  });
  return error as E & { readonly executorFailureReason: CallbackFailureReason };
}
