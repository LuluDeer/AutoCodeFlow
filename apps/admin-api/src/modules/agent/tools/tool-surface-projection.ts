/**
 * Wave 33 · C01/C16：**能力集 → 工具面投影**（纯函数、零 IO）。
 *
 * ## 这个模块解决什么
 *
 * 改造前，员工会话能看见哪些工具**只由** `SESSION_TOOL_ALLOWLIST[session.kind]`
 * 决定（`tool-registry.ts`），而岗位能力集 `capability_set` 只参与求值（E∩G∩S）、
 * a2a 访问与本地文件域判定——**不进工具选择**。于是「授予某员工 `notify.send`」
 * 与「它的模型看得见 notify.send」是两件互不相干的事：无人值守会话无论被授予
 * 什么能力，工具面都是同一份写死的清单。
 *
 * 本模块把「被授予的能力」投影成「工具面」的第二维，并**只做减法**：
 *
 *   ```text
 *   工具面 = kind 白名单（candidates） ∩ ({ 基础工具 } ∪ 被授予能力映射到的工具)
 *   ```
 *
 * ## 关键不变量（违反任何一条都属于安全缺陷）
 *
 * ① **永不加法**：`tools ⊆ candidates` 恒成立。能力集再宽，也只能在 kind 白名单
 *    之内选择；任何「能力把白名单之外的工具放出来」的实现都是把能力授予当成了
 *    白名单绕过（单测里用真实注册表做反证：授予 `node.dispatch` 不会让
 *    `employee_run` 多出 `dispatch_to_my_node`）。
 * ② **未授予 = 行为不变**：`capabilitySet == null`（非员工会话 / 存量行 / 无法判定）
 *    ⇒ 成员集合与改造前**逐字相同**。这是把改造限定在员工会话、不波及
 *    chat/ops_watch/incident 等既有会话类型的唯一保证。
 * ③ **投影 != 放行**：本模块只决定「下发给模型的函数定义里有没有这个工具」。
 *    真正能不能执行仍由 `agent-boundary.service` + employee 求值门禁判（fail-closed）。
 *    因此投影口径偏保守（少暴露）永远安全，偏宽也不会绕过闸门——但**不要**因为
 *    「反正闸门会拒」就把这里写成 fail-open：让模型看得见一个必然被拒的工具，
 *    只会浪费轮次预算并制造误判审计行。
 *
 * ## 与求值侧（`resolveToolCapability`）的同源关系
 *
 * `tool-capability-map.ts` 的「工具 → 能力」表**由本文件的 CAPABILITY_TO_TOOLS 派生**，
 * 反向不再有第二份字面量。历史上那张表是手写的，而「能力 → 工具」不存在——
 * 手写两张互逆的表必然漂移（新增一条忘了改另一边），所以这里只留一处真值。
 *
 * 唯一的方向差异：求值侧读「工具 → 能力」（这次调用需要什么能力），投影侧读
 * 「能力 → 工具」（这次授予能看见哪些工具）。两者共用同一份映射，语义天然一致。
 */

import { ALL_AGENT_TOOL_SPECS } from "./tool-registry";

/**
 * 能力 key → 可解锁的工具名。**唯一真值**；`tool-capability-map.ts` 的反向表由它派生。
 *
 * 只登记**已经存在生产者**的能力：`capability_set` 由管理员在能力注册表登记，
 * 员工发布版本引用；这里的 key 必须与 `capabilities.key` 逐字相同。
 *
 * 为什么不顺手多加几条（例如把 `sop_publish` 挂到某个能力上）：`capability_set`
 * 里今天没有任何一条与它们对应，凭空造 key 等于发明一个没有生产者的枚举——
 * 与 `SESSION_PHASE_TOOL_ALLOWLIST` 保持空表的理由同源（先有落库的事实，再往表里写键）。
 *
 * 一个能力对应多个工具是允许的（例如未来的 `notify.send` / `notify.broadcast`）；
 * 但**一个工具只能挂一个能力**——否则「工具 → 能力」不是反函数，求值侧无法判定
 * 该用哪个 key，派生时会直接抛错（见 `tool-capability-map.ts`）。
 */
export const CAPABILITY_TO_TOOLS: Readonly<Record<string, readonly string[]>> =
  Object.freeze({
    // P1.2 受控外发例外（能力注册表 key 同名为 notify.send）。
    "notify.send": Object.freeze(["notify.send"]),
    // P3-B 主管裁决：L2 主管员工的 capability_set 必须含该 key，才可能通过求值。
    "decision.resolve": Object.freeze(["resolve_subordinate_decision"]),
    // ADR-055：派活到本人 personal 执行器。
    "node.dispatch": Object.freeze(["dispatch_to_my_node"]),
    // Wave 33 · C05：运行期写记忆。写面工具必须有能力映射，否则
    // employee_chat 门禁按 UNMAPPED_TOOL fail-closed（白名单放行也没用）；
    // 投影侧同一条映射决定「未授予时模型看不见 remember」。
    "memory.write": Object.freeze(["remember"]),
    // Wave 34 · W34-3：员工侧委派（delegate_to_employee，仅 employee_chat）。
    // 同一个键复用既有语义「把活交出去」：没有它可以读、可以请示，就是不能派活。
    "delegation.propose": Object.freeze(["delegate_to_employee"]),
    // Wave 38 · W38-1（r74 P0-1）：本轮交付物声明（present）。
    //
    // 这条映射有两个必要消费方，缺一即 fail-closed：
    //   ① `employee_run` / `employee_chat` 门禁：present 是 write tier，非 read 工具
    //      必须能在 `Capability.key` 空间里求值（`tool-capability-map.ts` 由本表反演），
    //      否则 `UNMAPPED_TOOL` 直接拒绝——白名单放行也没用；
    //   ② 投影侧：员工版本未授予该能力时，模型**看不见** present（而不是看得见却必然被拒）。
    // 为什么单独开一个新 key 而不复用别的：「声明本轮产出了什么」是产出账本的门票，
    // 与外发（notify.send）、裁决（decision.resolve）、记忆（memory.write）、委派
    // （delegation.propose）都不是同一件事；复用任一既有 key 都会让那条能力悄悄
    // 多解锁一个工具（能力语义被稀释）。
    "deliverable.declare": Object.freeze(["present"]),
  });

/**
 * **基础工具**：不要求任何能力授予、任何员工会话都保留的工具集。
 *
 * ### 为什么是「注册表里 tier === "read" 的全集」而不是一份名字清单
 *
 * ① **与求值侧逐字同口径**：`resolveToolCapability(toolName, tier)` 对
 *    `tier === "read"` 返回 `not-required`（只读工具不要求能力）。投影若把只读工具
 *    也按能力裁剪，就会出现「求值说不需要能力、投影却把它藏起来」——员工连读都读不到，
 *    而这条裁剪完全没有安全收益（只读面本来就被闸门的 scope/tier 检查覆盖）。
 * ② **不制造第二份真值**：硬编码 50+ 个只读工具名，新增只读工具时必然漏改
 *    （`SESSION_PHASE_TOOL_ALLOWLIST` 空表的历史教训是「表里写宽了/忘了写」都是静默的）。
 *    这里由注册表的 `tier` 派生，模块加载时一次性冻结。
 * ③ **宽一点不会放宽工具面**：基础集只在与 candidates 求交之后生效（见不变量 ①），
 *    所以「基础集包含某个工具」只意味着「kind 白名单允许它时不会被能力裁掉」。
 *
 * 例外说明：`raise_decision`（read tier）虽然被 `EMPLOYEE_CHAT_ONLY_TOOLS` 排除在
 * 「通用只读集」之外，但它属于基础集是正确的——它是员工的控制面升级通道，
 * registry 注释明确写了「不应要求岗位 capability 授权」；能否看得见由 kind 白名单决定
 * （只有 employee_chat 显式放行）。
 */
export const CAPABILITY_FREE_TOOLS: ReadonlySet<string> = new Set(
  ALL_AGENT_TOOL_SPECS.filter((t) => t.tier === "read").map((t) => t.name),
);

/**
 * 单次下发给模型的工具数上限（C16）。
 *
 * ## 为什么是 80 而不是更紧的数字
 *
 * 上限必须**先覆盖现状，再只做超限告警**——否则它第一天就在裁工具。实测
 * （HEAD 8ce4128a8）：`ALL_AGENT_TOOL_SPECS` 共 63 条，硬禁用 2 条，即 chat 的
 * 全量为 **61** 条。任务书建议的 60 会立刻把 chat 的第 61 条工具裁掉（按排序它是
 * 最后一个写工具），既是**行为回归**（管理员自己的对话面少一个工具），也会让
 * `tool-executor.service.spec.ts` 里「chat 见全集 − 硬禁用」那条既有断言变红。
 *
 * 80 给下一批工具留约 30% 增长空间，同时仍是一个**显式的**天花板：此前它不存在，
 * 工具表随注册表线性增长，没人知道下次新增会不会顶穿 prompt 预算。可经
 * `ToolExecutorService.setMaxProjectedTools` 注入（按模型窗口调、或在测试里压小
 * 以验证截断分支）。
 *
 * 顺序与上限的配合很重要：**基础工具在前**，所以真的发生截断时被砍掉的是
 * 能力解锁的写工具，而不是读工具——后者是任何会话完成工作的最低依赖。
 */
export const MAX_PROJECTED_TOOLS = 80;

/** 投影只看这两个字段，所以 spec 与「下发定义」两种形状都能直接传进来。 */
export interface ToolSurfaceItem {
  readonly name: string;
  readonly tier: string;
}

export interface CapabilityToolProjection<T extends ToolSurfaceItem> {
  /** 排序 + 截断后的工具面（恒为 candidates 的子集）。 */
  tools: T[];
  /** 本次**真的贡献了工具**的能力 key（字典序）。已知但工具全被 candidates 裁掉的 key 不在此列。 */
  granted: readonly string[];
  /** 能力注册表里**没有映射条目**的 key（字典序）。既不授予工具，也不报错。 */
  unmapped: readonly string[];
  /** 是否因上限被截断（`tools.length === maxTools` 且候选更多）。 */
  truncated: boolean;
}

/** 码点序（不用 `localeCompare`：它随运行环境的 locale 变，排序就不可复现）。 */
function compareByName(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/**
 * 确定性排序：**基础工具在前**，组内按名字码点序。
 *
 * 为什么基础工具在前：截断发生时先砍能力解锁的写工具，保留最低依赖的读工具。
 * 为什么必须排序：`availableTools` 的输出直接进 prompt（工具 schema 占上下文），
 * 顺序漂移会让同一会话在两轮之间产生无意义的 prompt 差异，也让人工比对 diff 失效。
 */
function sortToolSurface<T extends ToolSurfaceItem>(items: readonly T[]): T[] {
  const rank = (t: T): number => (CAPABILITY_FREE_TOOLS.has(t.name) ? 0 : 1);
  return [...items].sort((a, b) => {
    const d = rank(a) - rank(b);
    return d !== 0 ? d : compareByName(a.name, b.name);
  });
}

/** 按名去重（保留首次出现的那条）。重名会让上限被重复项吃掉，也让排序不再稳定。 */
function dedupeByName<T extends ToolSurfaceItem>(items: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of items) {
    if (seen.has(item.name)) continue;
    seen.add(item.name);
    out.push(item);
  }
  return out;
}

/**
 * 把「能力集」投影成工具面。
 *
 * @param candidates 候选工具面（员工会话 = `SESSION_TOOL_ALLOWLIST[kind]` 解析出的 spec）。
 * @param capabilitySet 会话快照上的能力集：
 *   - `null` / `undefined` ⇒ **未授予/非员工会话**，成员集合逐字等于 candidates：
 *     不做任何能力裁剪（仅追加 C16 的确定性排序与上限）；
 *   - `[]` ⇒ 员工会话但一个能力都没授予 ⇒ 只保留 {@link CAPABILITY_FREE_TOOLS}；
 *   - 非空 ⇒ {@link CAPABILITY_FREE_TOOLS} ∪ 被授予能力映射到的工具，再与 candidates 求交。
 * @param options.maxTools 上限（缺省 {@link MAX_PROJECTED_TOOLS}）；非法值直接抛——
 *   「上限配错」静默退化成「无上限」正是这个上限存在的反面。
 */
export function projectToolsForCapabilities<T extends ToolSurfaceItem>(
  candidates: readonly T[],
  capabilitySet: readonly string[] | null | undefined,
  options: { maxTools?: number } = {},
): CapabilityToolProjection<T> {
  const maxTools = options.maxTools ?? MAX_PROJECTED_TOOLS;
  if (!Number.isInteger(maxTools) || maxTools <= 0) {
    throw new Error(
      `projectToolsForCapabilities: maxTools 必须是正整数（收到 ${String(maxTools)}）`,
    );
  }

  const deduped = dedupeByName(candidates);

  // ── 未授予/非员工会话：成员集合不变（不变量 ②）──────────────────────
  if (capabilitySet === null || capabilitySet === undefined) {
    const ordered = sortToolSurface(deduped);
    const tools = ordered.slice(0, maxTools);
    return {
      tools,
      granted: [],
      unmapped: [],
      truncated: tools.length < ordered.length, // mutation-residue-ok: 截断按候选总数与 maxTools 派生，不是固定常量
    };
  }

  // ── 员工会话：基础集 ∪ 能力解锁集 ──────────────────────────────────
  const grantable = new Set<string>(CAPABILITY_FREE_TOOLS);
  const mappedByKey = new Map<string, readonly string[]>();
  const unmapped = new Set<string>();
  for (const raw of capabilitySet) {
    // 防御：坏元素（非字符串/空白）一律跳过，**不能**因为它退化成「不裁剪」。
    if (typeof raw !== "string") continue;
    const key = raw.trim();
    if (key === "" || mappedByKey.has(key) || unmapped.has(key)) continue;
    const mapped = CAPABILITY_TO_TOOLS[key];
    if (!mapped || mapped.length === 0) {
      // 未知能力 key：不授予任何工具。这里**不抛错**——能力注册表可能比投影表新
      // （管理员先登记了能力，工具侧还没接），把整个会话打挂不是 fail-closed，
      // 是制造不可用；由上层把 unmapped 记进日志/审计即可。
      unmapped.add(key);
      continue;
    }
    mappedByKey.set(key, mapped);
    for (const name of mapped) grantable.add(name);
  }

  const ordered = sortToolSurface(deduped.filter((t) => grantable.has(t.name)));
  const tools = ordered.slice(0, maxTools);
  const keptNames = new Set(tools.map((t) => t.name));
  const granted = [...mappedByKey.entries()]
    .filter(([, names]) => names.some((n) => keptNames.has(n)))
    .map(([key]) => key)
    .sort(compareByName);

  return {
    tools,
    granted,
    unmapped: [...unmapped].sort(compareByName),
    truncated: tools.length < ordered.length, // mutation-residue-ok: 截断按候选总数与 maxTools 派生，不是固定常量
  };
}
