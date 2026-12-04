/**
 * R70 / dead-code C-12 D3 `cross-package-metric-parity`：CLI 与 admin-web 两份
 * 「实际在跑」换算实现的**反漂移判据**。
 *
 * ## 背景（这笔账是 R68 留下的，C-12 D3 发现它其实没生效）
 *
 * `packages/acf-cli` 与 `apps/admin-web` 互不共享代码（CLI 的 tsconfig `rootDir`
 * 是 `./src`，静态跨包 import 会被 TS6059 拒绝并破坏构建），所以「实际在跑 =
 * 已占 − 预留」这条口径在两处各有一份实现：
 *
 * · web：`apps/admin-web/src/utils/executor-metrics.ts::resolveRunningCount`
 *   （+ `displayedRunningCount` / `hasInconsistentMetrics` 一族）；
 * · CLI：`packages/acf-cli/src/commands/executors.ts::actualRunningCount`。
 *
 * ## 本文件此前为什么会「永绿」（D3 的核心问题）
 *
 * 旧版本把 web 侧 import **注释掉**，期望值是一张手工冻结的快照表 —— 于是 web 侧
 * 改任何一条规则，本文件照旧绿：防漂移判据形同虚设，只剩「CLI 没变」这一半。
 *
 * ## 现在的做法：期望值由**真实函数**现算
 *
 * 本文件用**动态 `import()`（运行时解析绝对 file URL）**加载 web 侧真实模块，
 * 每组输入的期望值都由 `resolveRunningCount` 现场产出，再与 CLI 的
 * `actualRunningCount` 对比 —— 表里不再有任何「手抄数字」。
 *
 * 选型理由（为什么不是静态 import）：CLI 的 `tsconfig.json` 是
 * `rootDir: ./src` + `include` 只覆盖 `src/` 全量，静态 import 会让 tsc 把 web 侧文件
 * 拉进编译图并报 `TS6059: File ... is not under 'rootDir'`，同时 `npm run build`
 * 的产物布局随之被破坏。动态 import 用**计算出的 specifier**，tsc 不解析、
 * 不加入编译图（`import(变量)` 的类型是 `Promise<any>`），运行时由 vitest/Node
 * 直接加载 `.ts`；两份包的 tsconfig / 构建产物都零改动。
 *
 * ## 两边的契约（先写清，断言才是可判的）
 *
 * · **数值口径一致**（reserved 已知时）：非有限 ⇒ 0、负数钳 0、下限钳 0、
 *   保留小数（2.5 − 0.5 = 2）。
 * · **唯一刻意差异**（`executors.ts:85-95` 头注、`executor-metrics.ts:28`）：
 *   `reservedSlots` 未知（null/undefined，旧版执行器未上报）时，web **回落旧口径**
 *   （= 已占槽位），CLI 返回 `null`（「无从算起」，CLI 必须与「算出 0」区分开）。
 *   该差异在本文件以**两条并列的显式断言**固定，而不是靠快照表掩盖。
 */
import { describe, it, expect } from 'vitest';

import { actualRunningCount } from '../commands/executors.js';

/** web 侧被测模块的最小形状（只取本文件需要的导出）。 */
interface WebMetricsModule {
  resolveRunningCount: (occupiedSlots: number, reservedSlots: number | null | undefined) => number;
}

/**
 * web 实现的**相对**位置（相对本文件）：`src/__tests__/` → `packages/acf-cli/`
 * → `packages/` → 仓库根。放在这里而不是写死绝对路径，避免换机器/CI 失效。
 */
const WEB_METRICS_SPECIFIER = '../../../../apps/admin-web/src/utils/executor-metrics.ts';

/**
 * 运行时加载 web 侧真实实现。
 *
 * `new URL(相对路径, import.meta.url)` 产出绝对 `file://` URL ⇒ 不依赖 cwd，
 * 也不依赖 vitest 的 root；import 上方的 `@vite-ignore` 是给 Vite 的显式声明：这个
 * specifier 是**运行时**才知道的，不要在构建期做静态分析（否则会给出
 * 「dynamic import cannot be analyzed」告警，且在某些配置下被改写成静态路径）。
 */
async function loadWebMetrics(): Promise<WebMetricsModule> {
  const href = new URL(WEB_METRICS_SPECIFIER, import.meta.url).href;
  const mod = (await import(/* @vite-ignore */ href)) as Partial<WebMetricsModule>;
  if (typeof mod.resolveRunningCount !== 'function') {
    throw new Error(
      `web 侧 resolveRunningCount 未加载到（${href}）：跨包 parity 判据失效，宁可红也不要永绿`,
    );
  }
  return { resolveRunningCount: mod.resolveRunningCount };
}

const web = await loadWebMetrics();

/** 调用 CLI 实现的薄封装（入参形状与 `Pick<Executor,…>` 对齐）。 */
function cli(occupied: number | null | undefined, reserved: number | null | undefined): number | null {
  return actualRunningCount({
    runningTaskCount: occupied as number | undefined,
    reservedSlots: reserved as number | null | undefined,
  });
}

/** 调用 web 实现的薄封装（`occupiedSlots` 是必填入参，脏值靠类型逃逸喂进去）。 */
function webCount(occupied: number | null | undefined, reserved: number | null | undefined): number {
  return web.resolveRunningCount(occupied as number, reserved);
}

const isUnknown = (reserved: number | null | undefined): boolean =>
  reserved === null || reserved === undefined;

/**
 * 本文件构造的两条输入轴（不做手工期望值，只列**输入**）。
 *
 * · occupied：空载 / 常规 / 满配 / 小数 / 负数 / 非有限（`NaN`、`±Infinity`）；
 * · reserved：未知（null、undefined）/ 0 / 合理预留 / 边界相等 / 预留大于已占
 *   / 小数 / 负数 / 非有限。
 *
 * 期望值一律由 web 真实实现 × CLI 真实实现现算 ⇒ 任一侧改规则都会红。
 */
const OCCUPIED_AXIS: Array<number | null | undefined> = [
  0, 3, 10, 2, 2.5, -5, Number.NaN, Number.POSITIVE_INFINITY,
];

const RESERVED_AXIS: Array<number | null | undefined> = [
  null, undefined, 0, 2, 0.5, 3, 8, -3, Number.NaN,
];

describe('R70 — CLI ↔ web 的「实际在跑」口径反漂移判据（期望值由真实实现现算）', () => {
  it('web 侧真实模块已加载（不是 mock、不是手抄快照）', () => {
    expect(typeof web.resolveRunningCount).toBe('function');
    // 抽样一条已知口径：10 已占 − 2 预留 = 8。若连这条都不成立，下面的对比无意义。
    expect(webCount(10, 2)).toBe(8);
  });

  it('reserved 已知 ⇒ 两侧**数值恒等**（跨包口径漂移的直接定义）', () => {
    const mismatches: string[] = [];
    for (const occupied of OCCUPIED_AXIS) {
      for (const reserved of RESERVED_AXIS) {
        if (isUnknown(reserved)) continue;
        const cliValue = cli(occupied, reserved);
        const webValue = webCount(occupied, reserved);
        if (cliValue !== webValue) {
          mismatches.push(`occupied=${String(occupied)} reserved=${String(reserved)} ⇒ cli=${String(cliValue)} web=${webValue}`);
        }
        // reserved 已知 ⇒ CLI 必须给出数值（不得偷懒返回 null）。
        expect(typeof cliValue).toBe('number');
      }
    }
    expect(mismatches).toEqual([]);
  });

  it('【显式差异】reserved 未知 ⇒ CLI 为 null，web 回落「已占槽位」', () => {
    // 差异的两边各自断言，不再靠快照表并列两列糊过去。
    // web 的「回落」口径用 CLI 在 reserved=0 上的结果当**同一口径的数值锚**：
    // 两边都认为「无预留 ⇒ 实际在跑 = 已占」，故 web(occupied, null) 必须等于
    // web(occupied, 0) = cli(occupied, 0)。这样连 occupied 的归一化规则也一起钉住
    // （若 web 改了负数/非有限归一化，这条同样会红）。
    for (const occupied of OCCUPIED_AXIS) {
      for (const reserved of [null, undefined] as const) {
        const cliValue = cli(occupied, reserved);
        const webValue = webCount(occupied, reserved);
        // ① CLI：未知 = 无从算起 ⇒ null（绝不能谎称 0 或已占）
        expect(cliValue).toBeNull();
        // ② web：回落旧口径 ⇒ 与「reserved=0」逐个相等
        expect(webValue).toBe(webCount(occupied, 0));
        expect(webValue).toBe(cli(occupied, 0));
      }
    }
  });

  it('【显式差异·文档示例】occupied=3, reserved=null ⇒ CLI null / web 3', () => {
    // 字面量锚：即便两侧**同时**被改成同一种错法，上面那些「一致性」断言也不会红，
    // 这条会红。数字取自 audit（dead-code C-12 D3）与两侧头注反复引用的例子。
    expect(cli(3, null)).toBeNull();
    expect(webCount(3, null)).toBe(3);
    expect(cli(3, undefined)).toBeNull();
    expect(webCount(3, undefined)).toBe(3);
  });

  it('矛盾态（reserved > occupied）⇒ 两侧都钳到 0，都不输出负数', () => {
    const clampCases: Array<[number, number]> = [[3, 8], [0, 2], [0, 8], [2, 3], [1, 1.5]];
    for (const [occupied, reserved] of clampCases) {
      expect(cli(occupied, reserved)).toBe(0);
      expect(webCount(occupied, reserved)).toBe(0);
    }
  });

  it('小数 / 负数 / 非有限：两侧归一化一致（保留小数、负数钳 0、非有限 ⇒ 0）', () => {
    const edgeCases: Array<[number, number]> = [
      [2.5, 0.5],
      [2.5, 0],
      [-5, 0],
      [-5, 3],
      [10, -3],
      [Number.NaN, 3],
      [10, Number.NaN],
      [Number.NEGATIVE_INFINITY, 2],
    ];
    for (const [occupied, reserved] of edgeCases) {
      expect(cli(occupied, reserved)).toBe(webCount(occupied, reserved));
    }
  });
});

/**
 * ## 输入矩阵：occupied × reservedSlots × runningExecutionIds
 *
 * `runningExecutionIds` 是**另一个账本**（只有真正领取到的执行才有 id，见
 * `ExecutorDetailPage.tsx:377-389` 与 `executor.entity.ts` 注释），两侧的「实际
 * 在跑」换算**都不读它** —— CLI 的 `actualRunningCount` 入参只有
 * `runningTaskCount` / `reservedSlots`，web 的 `resolveRunningCount` 只有
 * `occupiedSlots` / `reservedSlots`。
 *
 * 这条用例的判据因此是：**同一组 (occupied, reserved) 下，切换 ids 的三种状态
 * （null = 旧版未上报 / [] = 在线空闲 / 非空 = 那些执行在跑）不得改变任何一侧的
 * 结果**，同时两侧仍满足「已知 ⇒ 恒等、未知 ⇒ CLI null + web 回落」。
 *
 * 它同时也是一道防「把 ids.length 拿去当在跑数」的闸门：web 侧
 * `executor-detail-reserved-slots.test.tsx:21` 锁死过这条被否决的修法，这里从
 * 跨包角度再锁一次。
 */
const RUNNING_IDS_STATES: Array<{ label: string; ids: string[] | null | undefined }> = [
  { label: 'ids=null（旧版未上报）', ids: null },
  { label: 'ids=undefined（字段缺失）', ids: undefined },
  { label: 'ids=[]（在线空闲）', ids: [] },
  { label: 'ids=[exec-a]（1 条在跑）', ids: ['exec-a'] },
  { label: 'ids=[exec-a,exec-b,exec-c]（3 条在跑，故意多于 occupied）', ids: ['exec-a', 'exec-b', 'exec-c'] },
];

describe('R70 — 输入矩阵 occupied × reservedSlots × runningExecutionIds', () => {
  const OCCUPIED_MATRIX = [0, 1, 3, 10, -2, Number.NaN];
  const RESERVED_MATRIX: Array<number | null | undefined> = [null, undefined, 0, 1, 2, 8, -1, Number.NaN];

  it('runningExecutionIds 的任一状态都不参与「实际在跑」换算（两侧同判）', () => {
    // 结构判据：web 的换算函数只有**两个形参**（occupiedSlots / reservedSlots）
    // ⇒ `runningExecutionIds` 在**签名层面**就不可能参与换算。谁哪天给它加参数
    // （例如「用 ids.length 覆盖」这套已被否决的修法），这条立刻红。
    expect(web.resolveRunningCount.length).toBe(2);

    const reports: string[] = [];
    for (const occupied of OCCUPIED_MATRIX) {
      for (const reserved of RESERVED_MATRIX) {
        const baselineCli = cli(occupied, reserved);
        const webValue = webCount(occupied, reserved);
        const cell = `occupied=${String(occupied)} reserved=${String(reserved)}`;
        for (const state of RUNNING_IDS_STATES) {
          // 把 ids 挂到整行 Executor 形状上再调 CLI，模拟真实调用点
          // （调用方传的是整行实体，多余字段必须不参与换算）。
          const cliWithIds = actualRunningCount({
            runningTaskCount: occupied as number | undefined,
            reservedSlots: reserved as number | null | undefined,
            runningExecutionIds: state.ids,
          } as Parameters<typeof actualRunningCount>[0]);
          if (cliWithIds !== baselineCli) {
            reports.push(`${state.label} ${cell}: CLI 受 ids 影响（${String(baselineCli)} → ${String(cliWithIds)}）`);
          }
          // 同一格在 ids 各种状态下，与 web 的关系必须仍是文档约定的那一种：
          // reserved 已知 ⇒ 恒等；未知 ⇒ CLI null 且 web = 已占。
          if (isUnknown(reserved)) {
            if (cliWithIds !== null) {
              reports.push(`${state.label} ${cell}: CLI 期望 null，实得 ${String(cliWithIds)}`);
            }
            if (webValue !== cli(occupied, 0)) {
              reports.push(`${state.label} ${cell}: web 未回落到「已占槽位」（${webValue} ≠ ${String(cli(occupied, 0))}）`);
            }
          } else if (cliWithIds !== webValue) {
            reports.push(`${state.label} ${cell}: cli=${String(cliWithIds)} web=${webValue}`);
          }
        }
      }
    }
    expect(reports).toEqual([]);
  });

  it('矩阵每一格：已知 ⇒ 两侧相等；未知 ⇒ CLI null 且 web = 已占（按文档差异）', () => {
    const drift: string[] = [];
    const divergence: string[] = [];
    for (const occupied of OCCUPIED_MATRIX) {
      for (const reserved of RESERVED_MATRIX) {
        const cliValue = cli(occupied, reserved);
        const webValue = webCount(occupied, reserved);
        const cell = `occupied=${String(occupied)} reserved=${String(reserved)}`;
        if (isUnknown(reserved)) {
          if (cliValue !== null) divergence.push(`${cell}: CLI 期望 null，实得 ${String(cliValue)}`);
          // web 回落口径 = 同一实现上 reserved=0 的结果 = CLI 在 reserved=0 的结果
          if (webValue !== webCount(occupied, 0) || webValue !== cli(occupied, 0)) {
            divergence.push(`${cell}: web 未回落到「已占槽位」（实得 ${webValue}，占用口径 ${String(cli(occupied, 0))}）`);
          }
        } else if (cliValue !== webValue) {
          drift.push(`${cell}: cli=${String(cliValue)} web=${webValue}`);
        }
      }
    }
    expect(drift).toEqual([]);
    expect(divergence).toEqual([]);
  });

  it('矩阵规模自检（防止轴被人改空 ⇒ 用例变成永绿）', () => {
    expect(OCCUPIED_MATRIX.length).toBeGreaterThanOrEqual(6);
    expect(RESERVED_MATRIX.length).toBeGreaterThanOrEqual(8);
    expect(RUNNING_IDS_STATES.length).toBeGreaterThanOrEqual(5);
    // 两条轴的交集规模：确保「已知/未知」两类分支都被覆盖到。
    const known = RESERVED_MATRIX.filter((r) => !isUnknown(r)).length;
    expect(known).toBeGreaterThanOrEqual(6);
    expect(RESERVED_MATRIX.length - known).toBeGreaterThanOrEqual(2);
  });
});