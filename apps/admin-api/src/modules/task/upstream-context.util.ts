/**
 * FEAT-21 依赖触发链的上游结果透传纯函数（自 task.service.ts 抽出，见原注释）。
 * 由 task.service.ts 重新导出以保持既有 import 面。
 */
export const UPSTREAM_SENTINEL = "$upstream";

export interface UpstreamExecutionContext {
  executionId: string;
  status: string;
  result: Record<string, unknown> | null;
  errorMessage: string | null;
  failureReason: string | null;
  startTime: Date | null;
  endTime: Date | null;
  duration: number | null;
  executorAddress: string | null;
  exitCode: number | null;
}

/** 从上游执行行取透传上下文（结构化子集——logs 等大字段不进扇出路径）。 */
export function buildUpstreamContext(exec: {
  id: string;
  status: string;
  result?: Record<string, unknown> | null;
  errorMessage?: string | null;
  failureReason?: string | null;
  startTime?: Date | null;
  endTime?: Date | null;
  duration?: number | null;
  executorAddress?: string | null;
  exitCode?: number | null;
}): UpstreamExecutionContext {
  return {
    executionId: exec.id,
    status: exec.status,
    result: exec.result ?? null,
    errorMessage: exec.errorMessage ?? null,
    failureReason: exec.failureReason ?? null,
    startTime: exec.startTime ?? null,
    endTime: exec.endTime ?? null,
    duration: exec.duration ?? null,
    executorAddress: exec.executorAddress ?? null,
    exitCode: exec.exitCode ?? null,
  };
}

/**
 * G2（对照调研 S7 §2 G2 · Hatchet `initial_state='CANCELLED'`）：给「因上游失败
 * 而**没跑**」的下游执行行写一句可直接复核的原因。
 *
 * 为什么这行不是「失败」而是「取消」：没有任何进程跑过它——`errorMessage` 装的
 * 不是本任务的报错，而是「**谁**把我按下了、**为什么**」。三个要素缺一，运维就
 * 得回去翻上游的历史：上游**任务 id**（哪条边）、上游**执行 id**（哪一次）、
 * 上游**终态**（failed 还是 timeout/killed/cancelled）。
 *
 * 原因部分复用 `buildUpstreamContext` 的三个字段（errorMessage / failureReason /
 * exitCode）——这正是我们比 Hatchet 强的一维（它的 on-failure task 只拿
 * `finishedTaskRunIds()`，失败原因被包进 DAG 整体错误串、被取消的父输出不可见）。
 * **实现 G2 时不许把这一维丢掉**。
 *
 * 长度：上游 errorMessage 可能是几百 KB 的堆栈，`task_executions.errorMessage` 是
 * 无长度上限的 varchar——不截断会让一次扇出把几十 MB 文本写进执行历史表，故按
 * `UPSTREAM_CANCEL_REASON_MAX` 截断并显式标注（截断必须留痕，不能让读者以为
 * 原文就这么短）。
 */
export const UPSTREAM_CANCEL_REASON_MAX = 1000;

export function buildUpstreamCancellationMessage(params: {
  upstreamTaskId: string;
  upstreamStatus: string;
  executionId?: string | null;
  /** 本任务 `dependencies` 里指向该上游的键（显示名）——多上游时用于定位是哪条边。 */
  dependencyKeys?: readonly string[];
  errorMessage?: string | null;
  failureReason?: string | null;
  exitCode?: number | null;
}): string {
  const exec = params.executionId ? ` 的执行 ${params.executionId}` : "";
  const keys = params.dependencyKeys?.length
    ? `（依赖键：${params.dependencyKeys.join(", ")}）`
    : "";
  const head =
    `因上游失败而未执行：上游任务 ${params.upstreamTaskId}${exec} 以 ${params.upstreamStatus} 结束${keys}` +
    `；本任务未声明 runOnUpstreamFailure（失败边），故不触发执行，执行行按 cancelled 记录`;

  const detail: string[] = [];
  if (params.failureReason)
    detail.push(`failureReason=${params.failureReason}`);
  if (typeof params.exitCode === "number") {
    detail.push(`exitCode=${params.exitCode}`);
  }

  const raw = (params.errorMessage ?? "").trim();
  const err =
    raw.length > UPSTREAM_CANCEL_REASON_MAX
      ? `${raw.slice(0, UPSTREAM_CANCEL_REASON_MAX)}…（上游 errorMessage 已截断）`
      : raw;

  return [
    head,
    detail.length > 0 ? `（${detail.join(", ")}）` : "",
    err ? `上游原因：${err}` : "",
  ]
    .filter((part) => part.length > 0)
    .join("；");
}

/** walk 内部标记："该字符串不是哨兵，原样保留"。 */
const SENTINEL_SKIP = Symbol("sentinel-skip");

/**
 * G6 第二步：按**依赖别名**取上游输出——`$upstream("别名")` /
 * `$upstream("别名").result.foo`。
 *
 * 为什么需要：legacy `$upstream` 只透传「本次触发扇出的那一个上游」的上下文，
 * 无法表达「这条边传哪个上游的哪个字段」。别名 = `dependencies` 的键
 * （显示名），因此不需要迁移、不影响 GIN 索引。
 *
 * 解析期不做「别名必须存在」的强校验：dependencies 与 params 可分次 PATCH，
 * 校验会把「先存 params 后存依赖」的正常编辑顺序判 400。运行时未知别名解析为
 * null（显式缺失，脚本侧可判断），而不是保留哨兵字符串（那会被当普通参数）。
 */
const UPSTREAM_ALIAS_SENTINEL_RE =
  /^\$upstream\("([^"\\]{1,64})"\)(?:\.([A-Za-z0-9_.-]+))?$/;

/** 解析 `$upstream("alias")[.path]`；非该形态返回 null。 */
function parseUpstreamAliasSentinel(
  value: string,
): { alias: string; path: string | null } | null {
  const m = UPSTREAM_ALIAS_SENTINEL_RE.exec(value);
  if (!m) return null;
  return { alias: m[1], path: m[2] ?? null };
}

/** params 是否声明了**别名**哨兵（扇出侧据此决定是否批量取上游执行行）。 */
export function paramsDeclareUpstreamAlias(
  params: Record<string, unknown> | null | undefined,
): boolean {
  if (!params) return false;
  const walk = (node: unknown): boolean => {
    if (typeof node === "string")
      return parseUpstreamAliasSentinel(node) !== null;
    if (Array.isArray(node)) return node.some(walk);
    if (node !== null && typeof node === "object") {
      return Object.values(node).some(walk);
    }
    return false;
  };
  return walk(params);
}

/**
 * 深遍历判定 params 是否声明了 $upstream 哨兵（含 dot-path 变体）。
 * triggerDependentTasks 用它做**查询门**：本批下游无人 opt-in 时不读上游
 * 执行行——无声明场景连一笔查询都不产生（存量扇出逐字节零变化）。
 */
export function paramsDeclareUpstreamSentinel(
  params: Record<string, unknown> | null | undefined,
): boolean {
  if (!params) return false;
  const walk = (node: unknown): boolean => {
    if (typeof node === "string") {
      return (
        node === UPSTREAM_SENTINEL ||
        node.startsWith(`${UPSTREAM_SENTINEL}.`) ||
        parseUpstreamAliasSentinel(node) !== null
      );
    }
    if (Array.isArray(node)) return node.some(walk);
    if (node !== null && typeof node === "object") {
      return Object.values(node).some(walk);
    }
    return false;
  };
  return walk(params);
}

/**
 * 深遍历 params，把哨兵字符串替换为上游上下文（整对象或 dot-path 取值）。
 * 未命中任何哨兵时**返回原引用**（调用方据此判定"未注入"），命中时返回
 * 深拷贝后的新对象。ctx 内的 Date 原样保留（jsonb 序列化由驱动统一处理）。
 */
export function injectUpstreamContext(
  params: Record<string, unknown> | null | undefined,
  ctx: UpstreamExecutionContext | null,
  aliases: Record<string, UpstreamExecutionContext | null> = {},
): Record<string, unknown> | null {
  if (!params) return null;
  let touched = false;
  const resolvePath = (
    root: UpstreamExecutionContext,
    path: string,
  ): unknown => {
    let cur: unknown = root;
    for (const seg of path.split(".")) {
      if (cur === null || cur === undefined || typeof cur !== "object") {
        cur = null;
        break;
      }
      cur = (cur as Record<string, unknown>)[seg];
    }
    return cur === undefined ? null : cur;
  };
  const resolveString = (value: string): unknown => {
    const alias = parseUpstreamAliasSentinel(value);
    if (alias) {
      const root = aliases[alias.alias] ?? null;
      if (!root) return null;
      return alias.path === null ? root : resolvePath(root, alias.path);
    }
    if (!ctx) return SENTINEL_SKIP;
    if (value === UPSTREAM_SENTINEL) return ctx;
    if (value.startsWith(`${UPSTREAM_SENTINEL}.`)) {
      let cur: unknown = ctx;
      for (const seg of value.slice(UPSTREAM_SENTINEL.length + 1).split(".")) {
        if (cur === null || cur === undefined || typeof cur !== "object") {
          cur = null;
          break;
        }
        cur = (cur as Record<string, unknown>)[seg];
      }
      return cur === undefined ? null : cur;
    }
    return SENTINEL_SKIP;
  };
  const walk = (node: unknown): unknown => {
    if (typeof node === "string") {
      const resolved = resolveString(node);
      if (resolved !== SENTINEL_SKIP) {
        touched = true;
        return resolved;
      }
      return node;
    }
    if (Array.isArray(node)) return node.map(walk);
    if (node !== null && typeof node === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(node)) out[k] = walk(v);
      return out;
    }
    return node;
  };
  const replaced = walk(params) as Record<string, unknown>;
  return touched ? replaced : params;
}
