/**
 * 员工委派链（delegation chain）规则：链根 / 层级 / 链内回环。
 *
 * 形状照 `employee/org-tree.util.ts`：**纯函数 + 自带异常类型**，不 import 仓储、
 * 不 import `AppError`（否则 util → service → errors 三者成环）；服务层只把这
 * 里的 `DelegationChainRuleError.code` 原样映射成**同名**错误码。
 *
 * ## 为什么需要这一层
 *
 * 补链之前：A→B→A 完全合法，链深无上限。`loop-guard` 拦的是**速率**（窗口计数 /
 * 冷却），不是**链路**——只要放慢节奏，A↔B 可以无限互派。速率是症状，链路才是
 * 病根，所以这里补两道与时间无关的判据：
 *
 *  - **层级**：`depth > MAX_DELEGATION_DEPTH`（3）拒绝，链不可能无限延长；
 *  - **链内回环**：同一条链里同一 `(from,to)` 只允许出现一次
 *    （`delegationPairKey`），重复即说明同一段交接又在链里转回来了。
 *
 * `loop-guard` 的窗口计数保留为第二道：它能拦住「同一个人高频互派」这种链路判据
 * 看不见的形态（同一条链里 A、B 各出现一次，但来回很多轮）。
 */

/** 委派链最大节点数（含链根）：与员工管理链同口径 3 层。 */
export const MAX_DELEGATION_DEPTH = 3;

/**
 * 单次向上遍历的最大步数：脏数据（父指针成环）时防死循环。
 * 正常链在 `MAX_DELEGATION_DEPTH` 判定前就终止；这里只兜底环/超长链。
 */
export const MAX_DELEGATION_WALK_STEPS = 64;

/** 链上节点的事实源字段（委派实体子集，纯函数不依赖仓储）。 */
export interface DelegationChainNode {
  id: string;
  /** 链上直接前驱；链根为 null。 */
  parentDelegationId: string | null;
  /** 链根 id；迁移回填前/脏数据里可能为空（此时以父行自身为根）。 */
  rootId: string | null;
  /** 含链根的层级，从 1 起。 */
  depth: number;
  /**
   * 委派状态。**链位置计算刻意不读它**：取消/拒绝只是该单自身状态机的终点，
   * 不改变它在链里的历史位置（见 `computeDelegationChain`）。
   */
  status?: string;
}

/** 新委派在链中的位置：写库时直接落 `rootId` / `depth`。 */
export interface DelegationChainPosition {
  rootId: string;
  depth: number;
}

/** 链路规则违规码（与 `catalog/delegation-codes.ts` 同名，服务层原样映射）。 */
export type DelegationChainRuleCode =
  "DELEGATION_CHAIN_CYCLE" | "DELEGATION_CHAIN_DEPTH_EXCEEDED";

/** 委派链规则违规：由服务层映射为对应 `AppError` 错误码。 */
export class DelegationChainRuleError extends Error {
  constructor(readonly code: DelegationChainRuleCode) {
    super(code);
    this.name = "DelegationChainRuleError";
  }
}

/**
 * 层级判定：`depth` 必须落在 `1..maxDepth`。
 *
 * 非整数 / < 1 同样抛 `DELEGATION_CHAIN_DEPTH_EXCEEDED`——那是脏数据或漏算，
 * 按 fail-closed 处理：不让一条坏行成为绕过层级限制的入口。
 *
 * 与迁移 CHECK `depth BETWEEN 1 AND 8` 的分工：DB 那道是**外层栅栏**（留出把
 * 业务上限从 3 提到 8 的余量，不必再改 DDL），这里才是业务判据。
 */
export function assertDelegationDepth(
  depth: number,
  maxDepth = MAX_DELEGATION_DEPTH,
): number {
  if (!Number.isInteger(depth) || depth < 1 || depth > maxDepth) {
    throw new DelegationChainRuleError("DELEGATION_CHAIN_DEPTH_EXCEEDED");
  }
  return depth;
}

/**
 * 父指针环检测：从 `parentDelegationId` 出发沿 `loadParentId` 向上走，遇到
 * `selfId` 或已访问节点（脏数据自身的环）即抛 `DELEGATION_CHAIN_CYCLE`。
 * 超过 `maxSteps` 仍未走完同样按环 fail-closed（正常链远短于该上限）。
 */
export function assertNoChainCycle(
  selfId: string,
  parentDelegationId: string | null,
  loadParentId: (id: string) => string | null,
  maxSteps = MAX_DELEGATION_WALK_STEPS,
): void {
  const seen = new Set<string>([selfId]);
  let current = parentDelegationId;
  let steps = 0;
  while (current !== null) {
    if (seen.has(current)) {
      throw new DelegationChainRuleError("DELEGATION_CHAIN_CYCLE");
    }
    if (steps >= maxSteps) {
      throw new DelegationChainRuleError("DELEGATION_CHAIN_CYCLE");
    }
    seen.add(current);
    current = loadParentId(current);
    steps += 1;
  }
}

/**
 * 算出新委派在链中的位置（`rootId` / `depth`），并**在算的过程中**校验：
 *
 *  1. `parent` 为空 → 自成一链：`{ rootId: selfId, depth: 1 }`。
 *     「回落自身」而不是留 null——`root_id` 是判定链内回环的唯一范围键，
 *     留 null 会让同一链的行各自成为孤岛，判重直接失效。
 *  2. 有父 → 先 `assertNoChainCycle`（父指针成环时 fail-closed），
 *     再 `rootId = parent.rootId ?? parent.id`、`depth = parent.depth + 1`，
 *     最后 `assertDelegationDepth`。
 *
 * ## parent 已 cancelled 的确定行为
 *
 * `parent.status` **不参与**计算：取消只终结那一条交接自身的状态机，不切断历史链。
 * 若因父行取消就把新单提升成链根，同一条链会分裂出多个 root，链内回环判重随
 * 之失效（正是这次要修的病）。故：**允许在已取消的父之下继续派生，root/depth
 * 照父行算**。是否该允许「在已取消的父上继续派」，由服务层的 `(from,to)` 判重
 * 收口（同一段交接重复即被拒）。
 *
 * ## root 回落
 *
 * `parent.rootId` 为空（迁移 1790000000363 回填前的历史行、或外部写入漏填）时
 * 以父行自身 id 为根：保证「有父必有确定 root」这条不变量，不让 null 上线。
 *
 * @param loadParentId 父行的父指针（用于环检测）；缺省视为顶层，不再向上走。
 */
export function computeDelegationChain(
  selfId: string,
  parent: DelegationChainNode | null,
  loadParentId: (id: string) => string | null = () => null,
  maxDepth = MAX_DELEGATION_DEPTH,
  maxSteps = MAX_DELEGATION_WALK_STEPS,
): DelegationChainPosition {
  if (!parent) {
    return { rootId: selfId, depth: assertDelegationDepth(1, maxDepth) };
  }
  assertNoChainCycle(selfId, parent.id, loadParentId, maxSteps);
  // 父行自身的层级也要先合法：`depth = parent.depth + 1` 只在父行可信时才有意义。
  // 若放过 depth=0 的脏父行，子单会算成 1 —— 一条链里凭空多出一个「链根」，
  // 链内回环的判重范围随之分裂（正是这次要堵的口子）。
  assertDelegationDepth(parent.depth, maxDepth);
  const depth = assertDelegationDepth(parent.depth + 1, maxDepth);
  return { rootId: parent.rootId ?? parent.id, depth };
}

/** 参与链内判重的前缀：与 `loop-guard` 的 pairKey 一样带命名空间，避免与别的键混用。 */
const DELEGATION_PAIR_KEY_PREFIX = "delegation";

/** 判重键各部件的规范化：NFKC + 去首尾空白 + 小写（与 `loop-guard.util` 同口径）。 */
function normalizeDelegationPart(value: string): string {
  return String(value ?? "")
    .normalize("NFKC")
    .trim()
    .toLowerCase();
}

/**
 * 链内 `(from,to)` 对的规范键。三个部件都入键：
 *
 *  - `rootId`：判重范围是**一条链**。不同链里出现同一对是正常的（两个主管各自把
 *    同一件事交给同一个人），不该互相挡住；
 *  - `fromEmployeeId` / `toEmployeeId`：**保序**，A→B 与 B→A 是两把不同的键。
 *    信息单向流动时「又派回来」可能是一次正常退回；真正该拦的是同一段交接在链里
 *    重复出现。把方向抹掉会把合法的往返一并判死。
 *
 * 用 `JSON.stringify` 拼装而不是字符串分隔符：标识符里出现分隔符不会造成两侧不同
 * 输入拼出同一个键。
 */
export function delegationPairKey(
  rootId: string,
  fromEmployeeId: string,
  toEmployeeId: string,
): string {
  return `${DELEGATION_PAIR_KEY_PREFIX}:${JSON.stringify([
    normalizeDelegationPart(rootId),
    normalizeDelegationPart(fromEmployeeId),
    normalizeDelegationPart(toEmployeeId),
  ])}`;
}
